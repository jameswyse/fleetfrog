import { createHash } from "node:crypto";

import { Cache, Clock, Context, Duration, Effect, Layer, Option, Schema } from "effect";
import * as oidc from "openid-client";

import { SignInFailure } from "@fleetfrog/protocol/dashboard/auth";
import { isSignedInAdmin } from "@fleetfrog/protocol/dashboard/rpcs";
import { AuthSettings, Email, isHttpUrl, UserId } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions, hashSessionToken } from "./dashboardSessions.ts";
import { oidcCallbacks } from "./oidcCallbacks.ts";
import { UserStore } from "./userStore.ts";

import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";
import type { Role, OidcSettings } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { UserRecord } from "./userStore.ts";

const sameProvider = Schema.toEquivalence(AuthSettings.fields.oidc);

const fingerprintOf = (settings: OidcSettings) =>
  createHash("sha256").update(JSON.stringify(settings)).digest("base64url");

const OidcIntent = Schema.Literals(["SignIn", "Activate", "Link", "LinkTailscale"]);
type OidcIntent = typeof OidcIntent.Type;

export class OidcFailure extends Schema.TaggedError<
  OidcFailure,
  { readonly brand: unique symbol }
>()("OidcFailure", {
  kind: SignInFailure,
  detail: Schema.String,
  intent: OidcIntent,
  redirect: Schema.optionalKey(Schema.String),
}) {}

const pendingLifetime = Duration.minutes(10);
const longestPendingCookie = 3200;
const clockTolerance = Duration.minutes(1);

export interface ProviderApproval {
  readonly client: string;
  readonly complete: Effect.Effect<boolean, StorageError>;
}

interface ProviderSetup {
  readonly approval?: ProviderApproval | undefined;
  readonly settings: OidcSettings;
  readonly previous: OidcSettings | null;
  readonly enabled: boolean;
  readonly fields: readonly (keyof OidcSettings)[];
  readonly sessionHash: string;
}

export type OidcStart = { readonly redirect: string } & (
  | { readonly intent: "SignIn" }
  | { readonly intent: "Activate"; readonly sessionHash: string; readonly setup: string | null }
  | {
      readonly intent: "Link";
      readonly sessionHash: string;
      readonly confirmed: Pick<UserRecord, "id" | "passwordHash" | "tailscaleLogin">;
    }
  | {
      readonly intent: "LinkTailscale";
      readonly sessionHash: string;
      readonly tailscaleLogin: string;
    }
);

const pendingFields = {
  redirect: Schema.String,
  state: Schema.String,
  origin: Schema.String,
  provider: Schema.String,
  verifier: Schema.String,
  nonce: Schema.String,
  startedAt: Schema.Finite,
};

const Pending = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ ...pendingFields, intent: Schema.Literal("SignIn") }),
    Schema.Struct({
      ...pendingFields,
      intent: Schema.Literal("Activate"),
      setup: Schema.NullOr(Schema.String),
      sessionHash: Schema.String,
    }),
    Schema.Struct({
      ...pendingFields,
      intent: Schema.Literal("Link"),
      sessionHash: Schema.String,
      confirmed: Schema.Struct({
        id: UserId,
        passwordHash: Schema.NullOr(Schema.String),
        tailscaleLogin: Schema.NullOr(Schema.String),
      }),
    }),
    Schema.Struct({
      ...pendingFields,
      intent: Schema.Literal("LinkTailscale"),
      sessionHash: Schema.String,
      tailscaleLogin: Schema.String,
    }),
  ]),
);

const encodePending = Schema.encodeSync(Pending);
const decodePending = Schema.decodeOption(Pending);

const Claims = Schema.Struct({
  sub: Schema.String,
  email: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  preferred_username: Schema.optionalKey(Schema.String),
  email_verified: Schema.optionalKey(Schema.Boolean),
  picture: Schema.optionalKey(Schema.String),
  groups: Schema.optionalKey(Schema.Array(Schema.String)),
});

const decodeClaims = Schema.decodeUnknownOption(Claims);
const decodeEmail = Schema.decodeUnknownOption(Email);

function describe(cause: unknown) {
  if (!(cause instanceof Error)) {
    return String(cause);
  }

  return cause.cause instanceof Error ? `${cause.message}: ${cause.cause.message}` : cause.message;
}

function roleFromGroups(adminGroup: string | null, groups: ReadonlyArray<string>): Role | null {
  if (adminGroup === null) {
    return null;
  }

  return groups.includes(adminGroup) ? "admin" : "user";
}

function failure(kind: SignInFailure, detail: string) {
  return new OidcFailure({ kind, detail, intent: "SignIn" });
}

function during({ intent, redirect }: OidcStart) {
  return Effect.mapError((error: OidcFailure | StorageError) =>
    error._tag === "OidcFailure"
      ? new OidcFailure({ kind: error.kind, detail: error.detail, intent, redirect })
      : error,
  );
}

export class OidcSignIn extends Context.Service<
  OidcSignIn,
  {
    readonly prepare: (setup: ProviderSetup) => Effect.Effect<string>;
    readonly discoverIssuer: (settings: OidcSettings) => Effect.Effect<string, OidcFailure>;
    readonly start: (
      request: OidcStart,
      origin: string,
    ) => Effect.Effect<{ readonly url: URL; readonly pending: string }, OidcFailure | StorageError>;
    readonly finish: (callback: {
      readonly url: string;
      readonly state: string;
      readonly pending: string | undefined;
      readonly viewer: Effect.Effect<Option.Option<Viewer>, StorageError>;
    }) => Effect.Effect<
      {
        readonly token: string | null;
        readonly refreshIcon?: string;
        readonly resumed?: boolean;
        readonly redirect: string;
      },
      OidcFailure | StorageError,
      DashboardSessions
    >;
  }
>()("fleetfrog/OidcSignIn") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const audit = yield* AuditLog;
      const { seal, open, resume, claim, remember } = yield* oidcCallbacks;

      let discovered: { readonly key: string; readonly config: oidc.Configuration } | null = null;

      const discover = (settings: OidcSettings) =>
        Effect.gen(function* () {
          const key = JSON.stringify(settings);

          if (discovered?.key === key) {
            return discovered.config;
          }

          const config = yield* Effect.tryPromise({
            try: () =>
              oidc.discovery(
                new URL(settings.issuerUrl),
                settings.clientId,
                settings.clientSecret,
                undefined,
                settings.issuerUrl.startsWith("http:")
                  ? // oxlint-disable-next-line typescript/no-deprecated -- an administrator can configure an http: issuer, which needs insecure requests
                    { execute: [oidc.allowInsecureRequests] }
                  : undefined,
              ),
            catch: (cause) =>
              failure(
                "ProviderUnreachable",
                `FleetFrog couldn't read the provider's details from ${settings.issuerUrl}. Check the issuer URL. (${describe(cause)})`,
              ),
          });

          discovered = { key, config };

          return config;
        });

      const setups = yield* Cache.make<string, ProviderSetup, OidcFailure>({
        capacity: 32,
        timeToLive: pendingLifetime,
        lookup: () => Effect.fail(failure("Expired", "Provider setup expired. Try again.")),
      });

      const setupFor = Effect.fnUntraced(function* (request: OidcStart) {
        if (request.intent !== "Activate" || request.setup === null) {
          return null;
        }

        const setup = yield* Cache.get(setups, request.setup);

        if (setup.sessionHash !== request.sessionHash) {
          return yield* failure("Expired", "Your session changed. Try again.");
        }

        return setup;
      });

      const configured = auth.current.pipe(
        Effect.flatMap(({ oidc: settings }) =>
          settings === null
            ? Effect.fail(failure("NotSetUp", "No sign-in provider is set up."))
            : Effect.succeed(settings),
        ),
      );

      return {
        prepare: Effect.fn("OidcSignIn.prepare")(function* (setup) {
          const id = oidc.randomState();
          yield* Cache.set(setups, id, setup);

          return id;
        }),
        discoverIssuer: Effect.fn("OidcSignIn.discoverIssuer")((settings) =>
          discover(settings).pipe(Effect.map((config) => config.serverMetadata().issuer)),
        ),
        start: Effect.fn("OidcSignIn.start")(
          function* (request, origin) {
            const setup = yield* setupFor(request);
            const settings = setup?.settings ?? (yield* configured);
            const config = yield* discover(settings);
            const now = yield* Clock.currentTimeMillis;
            const state = oidc.randomState();
            const nonce = oidc.randomNonce();
            const verifier = oidc.randomPKCECodeVerifier();

            const challenge = yield* Effect.promise(() =>
              oidc.calculatePKCECodeChallenge(verifier),
            );

            const sealReturningTo = (redirect: string) =>
              seal(
                encodePending({
                  ...request,
                  redirect,
                  state,
                  origin,
                  provider: fingerprintOf(settings),
                  verifier,
                  nonce,
                  startedAt: now,
                }),
              );

            let pending = sealReturningTo(request.redirect);

            if (pending.length > longestPendingCookie) {
              pending = sealReturningTo(new URL(request.redirect, origin).pathname);
            }

            return {
              url: oidc.buildAuthorizationUrl(config, {
                redirect_uri: new URL("/auth/oidc/callback", origin).href,
                scope: "openid email profile",
                code_challenge: challenge,
                code_challenge_method: "S256",
                state,
                nonce,
                ...((request.intent === "Link" || request.intent === "LinkTailscale") && {
                  max_age: "0",
                }),
              }),
              pending: pending.length <= longestPendingCookie ? pending : sealReturningTo("/"),
            };
          },
          (effect, request) => effect.pipe(during(request)),
        ),
        finish: Effect.fn("OidcSignIn.finish")(function* ({ url, state, pending, viewer }) {
          const started =
            pending === undefined
              ? null
              : open(pending).pipe(Option.flatMap(decodePending), Option.getOrNull);

          if (started?.state !== state || started.intent === "SignIn") {
            const session = Option.getOrNull(yield* viewer);

            if (session?._tag === "SignedIn") {
              const redirect = yield* resume(state, session.sessionHash);

              if (redirect !== null) {
                return { token: null, redirect, resumed: true };
              }
            }
          }

          if (pending === undefined) {
            return yield* failure("OtherBrowser", "This browser has no pending sign-in.");
          }

          if (started === null) {
            return yield* failure("Expired", "The sign-in cookie is no longer valid.");
          }

          if (started.state !== state) {
            return yield* failure("OtherBrowser", "This browser started a different sign-in.");
          }

          const expiresAt = started.startedAt + Duration.toMillis(pendingLifetime);

          return yield* Effect.gen(function* () {
            const setup = yield* setupFor(started);
            const settings = setup?.settings ?? (yield* configured);
            const now = yield* Clock.currentTimeMillis;

            if (fingerprintOf(settings) !== started.provider || now >= expiresAt) {
              return yield* failure("Expired", "Sign-in expired or settings changed. Try again.");
            }

            if (started.intent !== "Activate" && !(yield* auth.methods).provider) {
              return yield* failure("ProviderOff", "Signing in through a provider is off.");
            }

            const config = yield* discover(settings);
            const current = new URL(url, started.origin);
            const providerError = current.searchParams.get("error_description");

            if (providerError !== null) {
              return yield* failure(
                "ProviderRefused",
                `The callback carried this error: ${providerError.slice(0, 200)}`,
              );
            }

            const tokens = yield* Effect.tryPromise({
              try: () =>
                oidc.authorizationCodeGrant(config, current, {
                  pkceCodeVerifier: started.verifier,
                  expectedState: state,
                  expectedNonce: started.nonce,
                  idTokenExpected: true,
                }),
              catch: (cause) =>
                failure(
                  "Incomplete",
                  `The provider didn't complete the sign-in. (${describe(cause)})`,
                ),
            });

            const fromToken = tokens.claims();

            if (fromToken === undefined) {
              return yield* failure("Incomplete", "The provider didn't send an ID token.");
            }

            if (started.intent === "LinkTailscale" && fromToken.auth_time === undefined) {
              return yield* failure(
                "UndatedProviderSignIn",
                "The provider didn't say when the person signed in.",
              );
            }

            if (
              (started.intent === "Link" || started.intent === "LinkTailscale") &&
              fromToken.auth_time !== undefined &&
              fromToken.auth_time * 1000 < started.startedAt - Duration.toMillis(clockTolerance)
            ) {
              return yield* failure(
                "ReusedProviderSignIn",
                `The provider reused an earlier sign-in, from ${Math.round((started.startedAt - fromToken.auth_time * 1000) / 1000)} seconds before this one started by the hub's clock.`,
              );
            }

            const fromUserInfo: Partial<oidc.UserInfoResponse> =
              config.serverMetadata().userinfo_endpoint === undefined
                ? {}
                : yield* Effect.tryPromise({
                    try: () => oidc.fetchUserInfo(config, tokens.access_token, fromToken.sub),
                    catch: (cause) =>
                      failure(
                        "Incomplete",
                        `The provider didn't share the profile. (${describe(cause)})`,
                      ),
                  });

            const claims = decodeClaims({ ...fromToken, ...fromUserInfo });

            if (Option.isNone(claims)) {
              return yield* failure("NoIdentity", "The provider didn't say who signed in.");
            }

            const { sub, email, name, preferred_username, picture, groups = [] } = claims.value;
            const address = decodeEmail(email);

            if (Option.isNone(address)) {
              return yield* failure(
                "NoEmail",
                "The provider didn't share an email address. Allow FleetFrog the email scope.",
              );
            }

            if (settings.requiredGroup !== null && !groups.includes(settings.requiredGroup)) {
              return yield* failure(
                "NotInRequiredGroup",
                `Only members of the ${settings.requiredGroup} group can sign in to FleetFrog.`,
              );
            }

            const groupRole = roleFromGroups(settings.adminGroup, groups);

            if (started.intent === "Activate" && groupRole === "user") {
              return yield* failure(
                "NotInAdminGroup",
                `You aren't in the ${settings.adminGroup} group, which makes people admins. Join it, or clear the admin group, then try again.`,
              );
            }

            const sessions = yield* DashboardSessions;
            const activating = started.intent === "Activate";

            return yield* auth.modifyEffect((latest) =>
              Effect.gen(function* () {
                if (
                  auth.overridden ||
                  !sameProvider(setup ? setup.previous : settings, latest.oidc) ||
                  latest.provider !== (setup ? setup.enabled : !activating)
                ) {
                  return yield* failure("Expired", "Sign-in settings changed. Try again.");
                }

                let own = null;

                if (started.intent !== "SignIn") {
                  const session = Option.getOrNull(yield* viewer);

                  if (
                    session?._tag !== "SignedIn" ||
                    session.sessionHash !== started.sessionHash ||
                    (activating && !isSignedInAdmin(session))
                  ) {
                    return yield* failure("Expired", "Your session changed. Try again.");
                  }

                  if (
                    started.intent === "Link" &&
                    !(yield* users.ownerIsStillConfirmed(started.confirmed))
                  ) {
                    return yield* failure("Expired", "Your account changed. Try again.");
                  }

                  own = session.userId;
                }

                const identity = {
                  issuer: config.serverMetadata().issuer,
                  subject: sub,
                  email: address.value,
                  name: name ?? preferred_username ?? null,
                  picture: picture !== undefined && isHttpUrl(picture) ? picture : null,
                  groupRole,
                };

                const claimed = yield* claim(state, expiresAt, identity);

                if (claimed === "Limited") {
                  return yield* failure(
                    "Incomplete",
                    "This provider account completed too many sign-ins in ten minutes.",
                  );
                }

                if (claimed === "Expired") {
                  return yield* failure("Expired", "The sign-in expired or was already used.");
                }

                if (setup?.approval && !(yield* setup.approval.complete)) {
                  return yield* failure(
                    "Expired",
                    "The approval request changed or expired. Review it again.",
                  );
                }

                if (own !== null && started.intent === "LinkTailscale") {
                  const { oidc: linked } = yield* users
                    .find(own)
                    .pipe(
                      Effect.catchTag("UserNotFound", () =>
                        Effect.fail(failure("Expired", "The account was deleted.")),
                      ),
                    );

                  if (linked?.issuer !== identity.issuer || linked.subject !== identity.subject) {
                    return yield* failure(
                      "OtherProviderAccount",
                      "That isn't the provider account the FleetFrog user is linked to.",
                    );
                  }

                  yield* users.linkTailscale({ userId: own, login: started.tailscaleLogin }).pipe(
                    Effect.catchTag("UserNotFound", () =>
                      Effect.fail(failure("Expired", "The account was deleted.")),
                    ),
                    Effect.catchTag(
                      ["TailscaleLoginTaken", "LinkedToAnotherTailscaleLogin"],
                      ({ _tag }) =>
                        Effect.fail(failure(_tag, "The Tailscale login can't be linked.")),
                    ),
                  );

                  return [{ token: null, redirect: started.redirect }, latest] as const;
                }

                const { user, roleChanged } =
                  own !== null && started.intent === "Link"
                    ? yield* users.linkProvider({ userId: own, identity }).pipe(
                        Effect.catchTags({
                          UserNotFound: () =>
                            Effect.fail(failure("Expired", "The account was deleted.")),
                          EmailTaken: () =>
                            Effect.fail(
                              failure(
                                "EmailInUse",
                                "Another FleetFrog user already has the provider account's email address.",
                              ),
                            ),
                          ProviderAccountTaken: () =>
                            Effect.fail(
                              failure(
                                "ProviderAccountTaken",
                                "That provider account belongs to another FleetFrog user.",
                              ),
                            ),
                        }),
                      )
                    : yield* users
                        .signInFromProvider({
                          ...identity,
                          emailVerified:
                            claims.value.email_verified === true &&
                            (fromUserInfo.email_verified === true ||
                              Option.contains(decodeEmail(fromToken["email"]), address.value)),
                          activating,
                        })
                        .pipe(
                          Effect.catchTag("EmailTaken", () =>
                            Effect.fail(
                              failure(
                                "EmailTaken",
                                "Another FleetFrog user already has that email address.",
                              ),
                            ),
                          ),
                        );

                if (activating && user.id !== own) {
                  return yield* failure("WrongAdminAccount", "Sign in with your admin account.");
                }

                const newSession = started.intent === "SignIn" || (!activating && roleChanged);

                if (!activating && roleChanged) {
                  yield* sessions.endForUser(user.id);
                }

                if (setup && setup.fields.length > 0) {
                  yield* audit.record(
                    { _tag: "OidcSettingsChanged", fields: setup.fields },
                    yield* audit.person(user.id),
                    setup.approval?.client,
                  );
                }

                if (setup?.enabled && started.intent === "Activate") {
                  yield* sessions.endOthers(started.sessionHash);
                } else if (activating) {
                  yield* audit.record(
                    { _tag: "SignInMethodChanged", method: "provider", enabled: true },
                    yield* audit.person(user.id),
                    setup?.approval?.client,
                  );
                }

                const token = newSession ? yield* sessions.start(user.id) : null;

                if (started.intent === "SignIn" && token !== null) {
                  yield* remember(state, hashSessionToken(token), started.redirect);
                }

                const since = setup?.fields.some((field) => field !== "providerName")
                  ? []
                  : (latest.signedInSinceProviderChange ?? []);

                const confirmed =
                  since.includes(user.id) && latest.providerIssuer === identity.issuer
                    ? latest
                    : {
                        ...latest,
                        providerIssuer: identity.issuer,
                        signedInSinceProviderChange: [...new Set([...since, user.id])],
                      };

                return [
                  {
                    token,
                    redirect: started.redirect,
                    ...(setup && { refreshIcon: settings.issuerUrl }),
                  },
                  activating ? { ...confirmed, oidc: settings, provider: true } : confirmed,
                ] as const;
              }),
            );
          }).pipe(during(started));
        }),
      };
    }),
  );
}
