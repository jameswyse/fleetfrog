import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import {
  CurrentCaller,
  Denied,
  ProjectsUnavailable,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  MobileSignInV1,
  MobileFleetV1,
  MobileReadingsV1,
  MobileUsageV1,
  MobileUsagePeriodV1,
  MobileLimitsV1,
  MobileSessionsV1,
  MobileConversationV1,
  MobileProjectsV1,
  MobileProblemsV1,
  MobilePullRequestsV1,
} from "@fleetfrog/protocol/dashboard/mobileV1";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { databaseTimeZones } from "../usage/databaseTimeZones.ts";
import { mobileFleet, readings } from "./mobileFleet.ts";
import {
  connectMobile,
  exchangeMobileCode,
  mobileAccount,
  requestedMobileHash,
  signedInHeaders,
} from "./mobileSessions.ts";
import { mobileLimits, usagePeriod } from "./mobileUsage.ts";
import { usage, sessions, conversation, projects, problems, pullRequests } from "./mobileWork.ts";
import { PhonePush } from "./notifications/applePush.ts";
import { subscription } from "./notifications/subscription.ts";

import type { Schema } from "effect";

const headers = { "cache-control": "no-store" };

function read<A, E, R>(
  schema: Schema.ConstraintCodec<A, unknown, unknown>,
  query: Effect.Effect<NoInfer<A> | null, E, R>,
) {
  const encode = HttpServerResponse.schemaJson(schema);

  return Effect.gen(function* () {
    const account = yield* mobileAccount;

    if (!account) {
      return HttpServerResponse.empty({ status: 401, headers });
    }

    const data = yield* query.pipe(
      Effect.provideService(CurrentCaller, {
        _tag: "Owner",
        owner: account.owner,
        role: account.role,
        projects: Effect.succeed("all" as const),
        history: Effect.succeed("all" as const),
        write: Effect.fail(new Denied()),
      }),
    );

    if (data === null) {
      return HttpServerResponse.empty({ status: 404, headers });
    }

    return yield* encode(data, {
      headers: signedInHeaders(account.expiresAt),
    });
  }).pipe(
    httpStorage,
    Effect.catchIf(
      (error) => error instanceof Denied,
      () => Effect.succeed(HttpServerResponse.empty({ status: 404, headers })),
    ),
    Effect.catchIf(
      (error) => error instanceof ProjectsUnavailable || error instanceof SearchTimeout,
      () => Effect.succeed(HttpServerResponse.empty({ status: 503, headers })),
    ),
  );
}

const fleet = read(MobileFleetV1, CurrentCaller.use(mobileFleet));

const encodeSignIn = HttpServerResponse.schemaJson(MobileSignInV1);

const signIn = Effect.gen(function* () {
  const account = yield* mobileAccount;

  if (!account) {
    return HttpServerResponse.empty({ status: 401, headers });
  }

  return yield* encodeSignIn(
    { accountId: account.owner, expiresAt: account.expiresAt },
    { headers: signedInHeaders(account.expiresAt) },
  );
}).pipe(httpStorage);

const signOut = Effect.gen(function* () {
  const hash = yield* requestedMobileHash;

  if (hash) {
    yield* DashboardSessions.use((store) => store.end(hash));
  }

  return HttpServerResponse.empty({ status: 204, headers });
}).pipe(httpStorage);

export const MobileRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/mobile/v1",
    PhonePush.useSync(({ send }) =>
      HttpServerResponse.jsonUnsafe(
        {
          version: 1,
          features: [
            "fleet",
            "readings",
            "alerts",
            "requests",
            "usage",
            "usagePeriods",
            "limits",
            "sessions",
            "projects",
            "pullRequests",
            "signIn",
            ...(send ? ["notifications"] : []),
          ],
        },
        { headers },
      ),
    ),
  ),
  HttpRouter.add("POST", "/mobile/v1/authorize", connectMobile),
  HttpRouter.add("POST", "/mobile/v1/token", exchangeMobileCode),
  HttpRouter.add("GET", "/mobile/v1/notifications", subscription),
  HttpRouter.add("POST", "/mobile/v1/notifications", subscription),
  HttpRouter.add("POST", "/mobile/v1/logout", signOut),
  HttpRouter.add("GET", "/mobile/v1/sign-in", signIn),
  HttpRouter.add("GET", "/mobile/v1/fleet", fleet),
  HttpRouter.add("GET", "/mobile/v1/machines/:machineId/:range", read(MobileReadingsV1, readings)),
  Layer.unwrap(
    databaseTimeZones.pipe(
      Effect.map((zones) =>
        Layer.mergeAll(
          HttpRouter.add("GET", "/mobile/v1/usage", read(MobileUsageV1, usage(zones))),
          HttpRouter.add(
            "GET",
            "/mobile/v1/usage/period",
            read(MobileUsagePeriodV1, usagePeriod(zones)),
          ),
        ),
      ),
    ),
  ),
  HttpRouter.add("GET", "/mobile/v1/limits", read(MobileLimitsV1, mobileLimits)),
  HttpRouter.add("GET", "/mobile/v1/sessions", read(MobileSessionsV1, sessions)),
  HttpRouter.add(
    "GET",
    "/mobile/v1/sessions/:session/:from",
    read(MobileConversationV1, conversation),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/sessions/:session/ending/:through",
    read(MobileConversationV1, conversation),
  ),
  HttpRouter.add("GET", "/mobile/v1/projects", read(MobileProjectsV1, projects)),
  HttpRouter.add("GET", "/mobile/v1/projects/:projectId", read(MobileProblemsV1, problems)),
  HttpRouter.add("GET", "/mobile/v1/pull-requests", read(MobilePullRequestsV1, pullRequests)),
);
