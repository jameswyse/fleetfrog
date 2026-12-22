import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import {
  authResponse,
  cookieOptions,
  describeSession,
  forbidden,
  sessionJson,
} from "./authResponse.ts";
import { DashboardSessions, sessionCookie } from "./dashboardSessions.ts";

export const session = HttpRouter.add(
  "GET",
  "/auth/session",
  Effect.gen(function* () {
    const sessions = yield* DashboardSessions;
    const request = yield* HttpServerRequest.HttpServerRequest;

    const viewer = yield* sessions
      .viewer(request.headers)
      .pipe(Effect.catchTag("NotSignedIn", () => Effect.succeed(null)));

    const response = yield* sessionJson(
      yield* describeSession(viewer?._tag === "SignedIn" ? viewer.userId : null),
    );

    if (viewer?._tag === "SignedIn") {
      yield* sessions.extend(viewer.sessionHash);
    }

    return response;
  }).pipe(authResponse),
);

export const logout = HttpRouter.add(
  "POST",
  "/auth/logout",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const sessions = yield* DashboardSessions;

    if (isCrossOrigin(request)) {
      return forbidden;
    }

    const viewer = yield* sessions.optionalViewer(request.headers);

    if (Option.isSome(viewer) && viewer.value._tag === "SignedIn") {
      yield* sessions.end(viewer.value.sessionHash);
    }

    return yield* HttpServerResponse.expireCookie(
      HttpServerResponse.empty({ status: 204 }),
      sessionCookie,
      cookieOptions(request),
    );
  }).pipe(authResponse),
);
