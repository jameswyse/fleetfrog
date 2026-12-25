import { Duration, Effect, Layer, Option, Result, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { localPath } from "@fleetfrog/protocol/dashboard/auth";
import { isSignedInAdmin } from "@fleetfrog/protocol/dashboard/rpcs";
import { PasswordAttempt } from "@fleetfrog/protocol/domain/user";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { requestOrigin } from "../http/requestOrigin.ts";
import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";
import { authResponse, cookieOptions, forbidden } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { confirmOwner } from "./confirmOwner.ts";
import { DashboardSessions, sessionCookieLifetime } from "./dashboardSessions.ts";
import { OidcSignIn } from "./oidcSignIn.ts";
import { UserStore } from "./userStore.ts";

import type { OidcFailure, OidcStart } from "./oidcSignIn.ts";

const oidcStateCookie = "fleetfrog_oidc_state";

const LinkRequest = Schema.Struct({ password: Schema.optionalKey(PasswordAttempt) });

const returnsTo = { SignIn: "/login", Activate: "/settings/authentication", Link: "/account" };

function failed({
  intent,
  kind,
  detail,
}: Pick<OidcFailure, "intent" | "kind"> & Partial<Pick<OidcFailure, "detail">>) {
  const page = returnsTo[intent];

  return Effect.logWarning("Sign-in through the provider didn't work").pipe(
    Effect.annotateLogs({ intent, kind, ...(detail !== undefined && { detail }) }),
    Effect.as(
      HttpServerResponse.redirect(`${page}?${new URLSearchParams({ failure: kind }).toString()}`),
    ),
  );
}

const toProvider = Effect.fnUntraced(function* (request: OidcStart) {
  const provider = yield* OidcSignIn;
  const incoming = yield* HttpServerRequest.HttpServerRequest;
  const origin = requestOrigin(incoming);

  if (Option.isNone(origin)) {
    return HttpServerResponse.text(
      "The request doesn't say which address you opened. Check that your proxy passes on the Host header.",
      { status: 400 },
    );
  }

  return yield* provider.start(request, origin.value).pipe(
    Effect.flatMap(({ url, state }) =>
      HttpServerResponse.setCookie(
        HttpServerResponse.redirect(url, { status: 303 }),
        oidcStateCookie,
        state,
        { ...cookieOptions(incoming), path: "/auth/oidc", maxAge: Duration.minutes(10) },
      ),
    ),
    Effect.catchTag("OidcFailure", failed),
  );
});

const start = HttpRouter.add(
  "GET",
  "/auth/oidc/start",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (!(yield* AuthSettingsStore.use((auth) => auth.methods)).provider) {
      return yield* failed({
        intent: "SignIn",
        kind: "ProviderOff",
      });
    }

    return yield* toProvider({
      intent: "SignIn",
      redirect: localPath(new URL(request.url, "http://hub").searchParams.get("redirect")),
    });
  }).pipe(authResponse),
);

const activate = HttpRouter.add(
  "POST",
  "/auth/oidc/activate",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    const viewer = yield* DashboardSessions.use((sessions) =>
      sessions.optionalViewer(request.headers),
    );

    if (isCrossOrigin(request) || Option.isNone(viewer) || !isSignedInAdmin(viewer.value)) {
      return forbidden;
    }

    return yield* toProvider({
      intent: "Activate",
      sessionHash: viewer.value.sessionHash,
      redirect: returnsTo.Activate,
    });
  }).pipe(authResponse),
);

const link = HttpRouter.add(
  "POST",
  "/auth/oidc/link",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    const viewer = yield* DashboardSessions.use((sessions) =>
      sessions.optionalViewer(request.headers),
    );

    if (isCrossOrigin(request) || Option.isNone(viewer) || viewer.value._tag !== "SignedIn") {
      return forbidden;
    }

    const refused = (kind: OidcFailure["kind"]) => failed({ intent: "Link", kind });

    if (!(yield* AuthSettingsStore.use((auth) => auth.methods)).provider) {
      return yield* refused("ProviderOff");
    }

    const { userId, sessionHash } = viewer.value;
    const account = yield* UserStore.use((users) => users.find(userId));

    const { password = "" } = yield* HttpServerRequest.schemaBodyUrlParams(LinkRequest).pipe(
      Effect.orElseSucceed(() => ({ password: "" })),
    );

    return yield* confirmOwner(account, password).pipe(
      Effect.andThen(toProvider({ intent: "Link", sessionHash, redirect: returnsTo.Link })),
      Effect.catchTags({
        WrongPassword: () => refused("WrongPassword"),
        TooManyAttempts: () => refused("TooManyAttempts"),
        OwnerUnconfirmed: () => refused("OwnerUnconfirmed"),
      }),
    );
  }).pipe(authResponse),
);

const callback = HttpRouter.add(
  "GET",
  "/auth/oidc/callback",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const provider = yield* OidcSignIn;
    const state = new URL(request.url, "http://hub").searchParams.get("state");

    if (state === null || request.cookies[oidcStateCookie] !== state) {
      return yield* failed({
        intent: "SignIn",
        kind: "OtherBrowser",
      });
    }

    const sessions = yield* DashboardSessions;

    const finished = yield* provider
      .finish({ url: request.url, state, viewer: sessions.optionalViewer(request.headers) })
      .pipe(Effect.result);

    if (Result.isFailure(finished)) {
      return yield* isStorageError(finished.failure)
        ? logStorageFailure(finished.failure).pipe(
            Effect.as(
              HttpServerResponse.text(
                "The hub couldn't access its data. Return to the FleetFrog page where you started and try again.",
                { status: 503 },
              ),
            ),
          )
        : failed(finished.failure);
    }

    const { token, redirect } = finished.success;

    const response =
      token === null
        ? HttpServerResponse.redirect(redirect)
        : yield* HttpServerResponse.setCookie(
            HttpServerResponse.redirect(redirect),
            sessions.cookie,
            token,
            { ...cookieOptions(request), maxAge: sessionCookieLifetime },
          );

    return yield* HttpServerResponse.expireCookie(response, oidcStateCookie, {
      ...cookieOptions(request),
      path: "/auth/oidc",
    });
  }).pipe(authResponse),
);

export const oidcRoutes = Layer.mergeAll(start, activate, link, callback);
