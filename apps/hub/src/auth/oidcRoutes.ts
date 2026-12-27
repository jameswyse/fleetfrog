import { Duration, Effect, Layer, Option, Result } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { localPath } from "@fleetfrog/protocol/dashboard/auth";
import { isSignedInAdmin } from "@fleetfrog/protocol/dashboard/rpcs";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { requestOrigin } from "../http/requestOrigin.ts";
import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";
import { authResponse, cookieOptions, forbidden } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions, sessionCookieLifetime } from "./dashboardSessions.ts";
import { OidcSignIn } from "./oidcSignIn.ts";

import type { OidcFailure, OidcStart } from "./oidcSignIn.ts";

const oidcStateCookie = "fleetfrog_oidc_state";

const returnsTo = {
  SignIn: "/login",
  Activate: "/settings/authentication",
  Link: "/account",
  LinkTailscale: "/account",
};

export function failed({
  intent,
  kind,
  detail,
  redirect,
}: Pick<OidcFailure, "intent" | "kind" | "redirect"> & Partial<Pick<OidcFailure, "detail">>) {
  const page = returnsTo[intent];

  const search = new URLSearchParams({
    failure: kind,
    ...(intent === "SignIn" && redirect !== undefined && { redirect }),
  });

  return Effect.logWarning("Signing in or linking an account didn't work").pipe(
    Effect.annotateLogs({ intent, kind, ...(detail !== undefined && { detail }) }),
    Effect.as(HttpServerResponse.redirect(`${page}?${search.toString()}`)),
  );
}

export const toProvider = Effect.fnUntraced(function* (request: OidcStart) {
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
    Effect.flatMap(({ url, pending }) =>
      HttpServerResponse.setCookie(
        HttpServerResponse.redirect(url, { status: 303 }),
        oidcStateCookie,
        pending,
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
    const redirect = localPath(new URL(request.url, "http://hub").searchParams.get("redirect"));

    if (!(yield* AuthSettingsStore.use((auth) => auth.methods)).provider) {
      return yield* failed({
        intent: "SignIn",
        kind: "ProviderOff",
        redirect,
      });
    }

    return yield* toProvider({ intent: "SignIn", redirect });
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

const callback = HttpRouter.add(
  "GET",
  "/auth/oidc/callback",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const provider = yield* OidcSignIn;
    const state = new URL(request.url, "http://hub").searchParams.get("state");

    const pending = request.cookies[oidcStateCookie];

    if (state === null || pending === undefined) {
      return yield* failed({
        intent: "SignIn",
        kind: "OtherBrowser",
      });
    }

    const sessions = yield* DashboardSessions;

    const finished = yield* provider
      .finish({
        url: request.url,
        state,
        pending,
        viewer: sessions.optionalViewer(request.headers),
      })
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

    const destination =
      redirect === null
        ? HttpServerResponse.text(
            `<!doctype html><html lang="en"><title>Signed in to FleetFrog</title>
            <p>You're signed in. The link was too long to save. Open the original link again to continue.</p>
            <a href="/">Go to the dashboard</a></html>`,
            {
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
            },
          )
        : HttpServerResponse.redirect(redirect);

    const response =
      token === null
        ? destination
        : yield* HttpServerResponse.setCookie(destination, sessions.cookie, token, {
            ...cookieOptions(request),
            maxAge: sessionCookieLifetime,
          });

    return yield* HttpServerResponse.expireCookie(response, oidcStateCookie, {
      ...cookieOptions(request),
      path: "/auth/oidc",
    });
  }).pipe(authResponse),
);

export const oidcRoutes = Layer.mergeAll(start, activate, callback);
