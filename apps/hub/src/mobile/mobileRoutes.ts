import { DateTime, Effect, Layer, Stream } from "effect";
import { Ndjson } from "effect/encoding";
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
  MobileLiveV1,
  MobileSandboxesV1,
  MobileReadingsV1,
  MobileUsageV1,
  MobileUsagePeriodV1,
  MobileLimitsV1,
  MobileSessionsV1,
  MobileConversationV1,
  MobileProjectsV1,
  MobileProblemsV1,
  MobilePullRequestsV1,
  MobileRepositoriesV1,
  MobileProjectOverviewV1,
  MobileProblemPageV1,
} from "@fleetfrog/protocol/dashboard/mobileV1";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { databaseTimeZones } from "../usage/databaseTimeZones.ts";
import { mobileFleet, readings } from "./mobileFleet.ts";
import { projectProblems, repositories } from "./mobileProjects.ts";
import { mobileSandboxes } from "./mobileSandboxes.ts";
import {
  connectMobile,
  exchangeMobileCode,
  mobileAccount,
  requestedMobileHash,
  signedInHeaders,
} from "./mobileSessions.ts";
import { mobileLimits, usagePeriod } from "./mobileUsage.ts";
import {
  overview,
  usage,
  sessions,
  conversation,
  projects,
  problems,
  pullRequests,
} from "./mobileWork.ts";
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

const live = Effect.gen(function* () {
  const account = yield* mobileAccount;

  if (!account) {
    return HttpServerResponse.empty({ status: 401, headers });
  }

  const { watch } = yield* LiveUsage;
  const context = yield* Effect.context<Effect.Services<typeof mobileAccount>>();

  const active = mobileAccount.pipe(
    Effect.map((current) => current?.owner === account.owner),
    Effect.provide(context),
  );

  const body = watch.pipe(
    Stream.takeWhileEffect(() => active),
    Stream.map(({ at, changed }) => ({
      at: DateTime.formatIso(at),
      changed: changed.map(({ machineId, stopped, usage: reading }) => ({
        machineId,
        stopped,
        cpu: reading.cpuUsedShare,
        usedMemory: reading.memoryUsedBytes,
        gpu: reading.gpuUsedShare ?? null,
        temperature: reading.cpuCelsius ?? null,
        receivedBytesPerSecond: reading.networkSpeed?.receivedBytesPerSecond ?? null,
        sentBytesPerSecond: reading.networkSpeed?.sentBytesPerSecond ?? null,
      })),
    })),
    Stream.pipeThroughChannelOrFail(Ndjson.encodeSchema(MobileLiveV1)()),
  );

  return HttpServerResponse.stream(body, {
    contentType: "application/x-ndjson",
    headers: { ...signedInHeaders(account.expiresAt), "x-accel-buffering": "no" },
  });
}).pipe(httpStorage);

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
            "liveReadings",
            "sandboxes",
            "alerts",
            "requests",
            "usage",
            "usagePeriods",
            "limits",
            "sessions",
            "projects",
            "pullRequests",
            "pullRequestDetails",
            "projectPages",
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
  HttpRouter.add("GET", "/mobile/v1/live", live),
  HttpRouter.add(
    "GET",
    "/mobile/v1/sandboxes",
    read(MobileSandboxesV1, CurrentCaller.use(mobileSandboxes)),
  ),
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
  HttpRouter.add(
    "GET",
    "/mobile/v1/pull-requests",
    read(MobilePullRequestsV1, pullRequests("all")),
  ),

  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/overview",
    read(MobileProjectOverviewV1, overview),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/repos",
    read(MobileRepositoriesV1, repositories("project")),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/machines/:machineId/repos",
    read(MobileRepositoriesV1, repositories("machine")),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/problems",
    read(MobileProblemPageV1, projectProblems("problems")),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/workarounds",
    read(MobileProblemPageV1, projectProblems("workarounds")),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/pull-requests",
    read(MobilePullRequestsV1, pullRequests("project")),
  ),
);
