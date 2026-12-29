import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { MobileFleetV1 } from "@fleetfrog/protocol/dashboard/mobileV1";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { mobileFleet } from "./mobileFleet.ts";
import { connectMobile, exchangeMobileCode, mobileAccount } from "./mobileSessions.ts";

const headers = { "cache-control": "no-store" };

const snapshot = HttpServerResponse.schemaJson(MobileFleetV1);

const fleet = Effect.gen(function* () {
  const account = yield* mobileAccount;

  if (!account) {
    return HttpServerResponse.empty({ status: 401, headers });
  }

  return yield* snapshot(yield* mobileFleet(account), { headers });
}).pipe(httpStorage);

const signOut = Effect.gen(function* () {
  const account = yield* mobileAccount;

  if (account) {
    yield* DashboardSessions.use((sessions) => sessions.end(account.hash));
  }

  return HttpServerResponse.empty({ status: 204, headers });
}).pipe(httpStorage);

export const MobileRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/mobile/v1",
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { version: 1, features: ["fleet", "alerts", "requests"] },
        { headers },
      ),
    ),
  ),
  HttpRouter.add("POST", "/mobile/v1/authorize", connectMobile),
  HttpRouter.add("POST", "/mobile/v1/token", exchangeMobileCode),
  HttpRouter.add("POST", "/mobile/v1/logout", signOut),
  HttpRouter.add("GET", "/mobile/v1/fleet", fleet),
);
