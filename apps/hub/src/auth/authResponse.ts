import { Effect, Option, Schema, SubscriptionRef } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { Session } from "@fleetfrog/protocol/dashboard/auth";
import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { isHttps } from "../http/requestOrigin.ts";
import { tailscaleIdentity } from "../http/serveSocket.ts";
import { PhonePush } from "../mobile/notifications/applePush.ts";
import { httpStorage, type StorageError } from "../persistence/storageFailure.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions, sessionCookieLifetime } from "./dashboardSessions.ts";
import { ProviderIconStore } from "./providerIconStore.ts";
import { UserStore } from "./userStore.ts";

import type { Cookies, HttpBody } from "effect/http";

import type { SignInMethods } from "@fleetfrog/protocol/dashboard/auth";
import type {
  CannotChangeOwnRole,
  EmailTaken,
  LastAdmin,
  RoleManagedByGroup,
  UserNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { NoAccount } from "./saveAdmin.ts";
import type { TailscaleRejected } from "./tailnetIdentity.ts";
import type { LinkedToAnotherTailscaleLogin, TailscaleLoginTaken } from "./userStore.ts";

const sessionJson = HttpServerResponse.schemaJson(Schema.toCodecJson(Session));

export function cookieOptions(request: HttpServerRequest.HttpServerRequest) {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isHttps(request),
  } as const;
}

export const forbidden = HttpServerResponse.text("Forbidden.", { status: 403 });

export function refuse(reason: string) {
  return HttpServerResponse.text(reason, { status: 409 });
}

const tailscaleMessages = {
  Off: "Tailscale sign-in is off. Choose another sign-in method.",
  NoIdentity:
    "Open the dashboard at its Tailscale address, on a device signed in to Tailscale as you.",
  InvalidEmail: "Use a Tailscale account with an email address as its login.",
  EmailTaken:
    "Another FleetFrog user already has your email address. If that's you, sign in the way you did before, then link Tailscale in your profile. If it's already linked, ask an admin to unlink it.",
};

export function authResponse<R>(
  effect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    | StorageError
    | TailscaleRejected
    | TailscaleLoginTaken
    | LinkedToAnotherTailscaleLogin
    | UserNotFound
    | EmailTaken
    | NoAccount
    | LastAdmin
    | RoleManagedByGroup
    | CannotChangeOwnRole
    | Cookies.CookiesError
    | HttpBody.HttpBodyError,
    R
  >,
) {
  return effect.pipe(
    httpStorage,
    Effect.catchTags({
      NoAccount: () =>
        Effect.succeed(
          HttpServerResponse.text("No account has that email address.", { status: 422 }),
        ),
      TailscaleRejected: ({ reason }) => Effect.succeed(refuse(tailscaleMessages[reason])),
      TailscaleLoginTaken: ({ email }) =>
        Effect.succeed(
          refuse(
            `The FleetFrog user ${email} already signs in with your Tailscale login. Unlink it from them under Users, then try again.`,
          ),
        ),
      LinkedToAnotherTailscaleLogin: ({ login }) =>
        Effect.succeed(
          refuse(
            `Your account is linked to the Tailscale login ${login}. Open the dashboard on a device signed in to Tailscale with it, or unlink it under Users.`,
          ),
        ),
      RoleManagedByGroup: () =>
        Effect.succeed(
          refuse(
            "The provider's admin group sets roles. Choose an existing admin or a new email address.",
          ),
        ),
    }),
    Effect.catchTag(["UserNotFound", "EmailTaken", "LastAdmin", "CannotChangeOwnRole"], () =>
      Effect.succeed(refuse("The account changed. Refresh and try again.")),
    ),
    Effect.catchTag(["CookiesError", "HttpBodyError"], (error) =>
      Effect.logError("Could not build the sign-in response", error._tag).pipe(
        Effect.as(HttpServerResponse.empty({ status: 500 })),
      ),
    ),
  );
}

const describeSession = Effect.fnUntraced(function* (userId: UserId | null) {
  const auth = yield* AuthSettingsStore;
  const preferences = yield* PreferencesStore;
  const repositoryLayouts = yield* RepositoryLayoutStore;
  const users = yield* UserStore;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { oidc } = yield* auth.current;
  const icon = yield* ProviderIconStore.use((icons) => SubscriptionRef.get(icons.current));

  if (auth.overridden) {
    return Session.cases.Open.make({
      preferences: yield* preferences.get(null),
      repositoryLayout: yield* repositoryLayouts.get(null),
    });
  }

  const { passwords, provider, tailscale } = yield* auth.methods;
  const identity = Option.getOrNull(tailscaleIdentity(request));

  const methods: SignInMethods = {
    passwords,
    provider:
      provider && oidc !== null ? { name: oidc.providerName, icon: icon?.id ?? null } : null,
    tailscale: tailscale ? { identity } : null,
  };

  if (userId === null) {
    return isSignInOn({ passwords, provider, tailscale })
      ? Session.cases.SignedOut.make({ methods })
      : Session.cases.NotSetUp.make({});
  }

  const account = yield* users.find(userId);
  const push = yield* Effect.serviceOption(PhonePush);

  return Session.cases.SignedIn.make({
    methods,
    ...(Option.isSome(push) && push.value.send && { mobileNotifications: true }),
    ...(identity !== null && {
      tailscaleLogin: identity.login,
      ownsTailscaleLogin: identity.login === account.tailscaleLogin,
    }),
    user: yield* users.describe(account),
    preferences: yield* preferences.get(userId),
    repositoryLayout: yield* repositoryLayouts.get(userId),
  });
});

export const sessionResponse = Effect.fnUntraced(function* (userId: UserId | null) {
  return yield* sessionJson(yield* describeSession(userId));
});

export const signedInResponse = Effect.fnUntraced(function* ({
  userId,
  token,
}: {
  readonly userId: UserId;
  readonly token: string;
}) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const response = yield* sessionResponse(userId);
  const { cookie } = yield* DashboardSessions;

  return yield* HttpServerResponse.setCookie(response, cookie, token, {
    ...cookieOptions(request),
    maxAge: sessionCookieLifetime,
  });
});
