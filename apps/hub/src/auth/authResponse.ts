import { Effect, Option, Schema, SubscriptionRef } from "effect";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";

import { Session } from "@fleetfrog/protocol/dashboard/auth";
import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { tailscaleIdentity } from "../http/serveSocket.ts";
import { httpStorage, type StorageError } from "../persistence/storageFailure.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { sessionCookie, sessionCookieLifetime } from "./dashboardSessions.ts";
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

import type { TailscaleRejected } from "./tailnetAccount.ts";

const sessionJson = HttpServerResponse.schemaJson(Schema.toCodecJson(Session));

export function cookieOptions(request: HttpServerRequest.HttpServerRequest) {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: Headers.get(request.headers, "x-forwarded-proto").pipe(
      Option.exists((protocol) => protocol === "https"),
    ),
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
  EmailTaken: "Another Tailscale login already uses this email. Sign in with that account.",
};

export function authResponse<R>(
  effect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    | StorageError
    | TailscaleRejected
    | UserNotFound
    | EmailTaken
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
    Effect.catchTag("TailscaleRejected", ({ reason }) =>
      Effect.succeed(refuse(tailscaleMessages[reason])),
    ),
    Effect.catchTag("RoleManagedByGroup", () =>
      Effect.succeed(
        HttpServerResponse.text(
          "The provider's admin group sets roles. Choose an existing admin or a new email address.",
          { status: 409 },
        ),
      ),
    ),
    Effect.catchTag(["UserNotFound", "EmailTaken", "LastAdmin", "CannotChangeOwnRole"], () =>
      Effect.succeed(
        HttpServerResponse.text("The account changed. Refresh and try again.", { status: 409 }),
      ),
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
  const { passwords, provider, tailscale } = yield* auth.methods;

  if (!isSignInOn({ passwords, provider, tailscale })) {
    return Session.cases.Open.make({
      preferences: yield* preferences.get(null),
      repositoryLayout: yield* repositoryLayouts.get(null),
    });
  }

  const methods: SignInMethods = {
    passwords,
    provider:
      provider && oidc !== null ? { name: oidc.providerName, icon: icon?.id ?? null } : null,
    tailscale: tailscale ? { identity: Option.getOrNull(tailscaleIdentity(request)) } : null,
  };

  if (userId === null) {
    return Session.cases.SignedOut.make({ methods });
  }

  const user = yield* users.find(userId).pipe(Effect.flatMap(users.describe));

  return Session.cases.SignedIn.make({
    methods,
    user,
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

  return yield* HttpServerResponse.setCookie(response, sessionCookie, token, {
    ...cookieOptions(request),
    maxAge: sessionCookieLifetime,
  });
});
