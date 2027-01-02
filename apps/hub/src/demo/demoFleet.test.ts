import { createHash, randomBytes, randomUUID } from "node:crypto";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  ManagedRuntime,
  Option,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { SqlClient } from "effect/sql";
import { afterAll, assert, beforeAll, describe, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import {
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
  MobileProblemPageV1,
  MobileProjectOverviewV1,
  MobileRepositoriesV1,
  MobileProblemsV1,
  MobilePullRequestsV1,
} from "@fleetfrog/protocol/dashboard/mobileV1";
import { addDays } from "@fleetfrog/protocol/domain/calendarDay";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityFeed } from "../activity/activityFeed.ts";
import { AuthRoutes } from "../auth/authRoutes.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ClientServer } from "../client/clientServer.ts";
import { wrappedForDeepSeek } from "../history/apps/testT3Prompts.ts";
import { StoredServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { disconnectDevice } from "../mobile/connectedDevices.ts";
import { mobileFleet } from "../mobile/mobileFleet.ts";
import { MobileRoutes } from "../mobile/mobileRoutes.ts";
import { mobileSessionHash } from "../mobile/mobileSessions.ts";
import { PhonePush } from "../mobile/notifications/applePush.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { demoClientId } from "./demoClient.ts";
import { DemoFleet } from "./demoFleet.ts";
import { demoMachines } from "./demoFleetData.ts";
import { DemoVisitor, VisitorSignedIn } from "./demoVisitor.ts";
import { DemoWork } from "./demoWork.ts";

import type { Scope } from "effect";

import type { Fleet, MachineCheckout } from "@fleetfrog/protocol/domain/fleet";
import type { MachineIconChoice } from "@fleetfrog/protocol/domain/machineIcon";

const config = Layer.unwrap(
  FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped()).pipe(
    Effect.map((libraryDirectory) =>
      testHubConfig({
        dashboardPort: 0,
        agentPort: 0,
        agentTls: "none",
        demo: true,
        libraryDirectory,
      }),
    ),
  ),
).pipe(Layer.provide(NodeFileSystem.layer));

const fastDemo = Layer.effect(Clock.Clock)(
  Clock.Clock.useSync((clock): Clock.Clock => ({
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    sleep: (duration) => clock.sleep(Duration.divideUnsafe(duration, 10)),
  })),
);

const FleetHub = DemoFleet.layer.pipe(
  Layer.provide(fastDemo),
  Layer.provideMerge(DemoVisitor.layer),
  Layer.provideMerge(StoredServices),
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(TestDatabase),
  Layer.provide(config),
);

const demo = ManagedRuntime.make(
  HttpRouter.serve(Layer.mergeAll(ClientServer, AuthRoutes, MobileRoutes), {
    disableLogger: true,
  }).pipe(
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.provide(VisitorSignedIn),
    Layer.provideMerge(DemoWork.pipe(Layer.provideMerge(FleetHub))),
    Layer.provide(config),
  ),
);

const demoTest = <A, E>(
  run: () => Effect.Effect<A, E, Scope.Scope | ManagedRuntime.ManagedRuntime.Services<typeof demo>>,
) =>
  liveEffect(() =>
    demo.contextEffect.pipe(Effect.flatMap((context) => run().pipe(Effect.provide(context)))),
  );

const decodeUsage = Schema.decodeUnknownSync(MobileUsageV1);
const decodePeriod = Schema.decodeUnknownSync(MobileUsagePeriodV1);
const decodeAccess = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));

const decodeFeatures = Schema.decodeUnknownSync(
  Schema.Struct({ features: Schema.Array(Schema.String) }),
);

const decodeLive = Schema.decodeUnknownSync(Schema.fromJsonString(MobileLiveV1));
const decodeSnapshot = Schema.decodeUnknownSync(MobileFleetV1);

const openDashboard = Effect.gen(function* () {
  const url = HttpServer.formatAddress((yield* HttpServer.HttpServer).address);

  return { url, visitor: yield* makeClient({ url, headers: {} }) };
});

const fleetWhere = (ready: (fleet: Fleet) => boolean) =>
  FleetFeed.use(({ watch }) =>
    watch("admin").pipe(Stream.filter(ready), Stream.runHead, Effect.map(Option.getOrThrow)),
  ).pipe(Effect.timeout("10 seconds"));

const fullyReported = (fleet: Fleet) =>
  fleet.machines.length === demoMachines.length &&
  fleet.machines.every(
    ({ connection, features, lastDiscoveryAt }) =>
      connection._tag === "Online" && (!features.repositories || lastDiscoveryAt !== null),
  ) &&
  fleet.repositories.length > 0;

function upstreamOf({ checkout }: MachineCheckout) {
  const { status } = checkout;

  return status._tag === "Read" && status.git.head._tag === "Branch"
    ? {
        upstream: status.git.head.upstream,
        changed: status.git.changed.total,
        operation: status.git.operation,
      }
    : null;
}

function find(fleet: Fleet, matches: (entry: MachineCheckout) => boolean) {
  const found = fleet.repositories.flatMap(({ checkouts }) => checkouts).find(matches);

  if (found === undefined) {
    throw new Error("The demo fleet has no checkout in that state.");
  }

  return found;
}

function current(fleet: Fleet, target: MachineCheckout) {
  return fleet.repositories
    .flatMap(({ checkouts }) => checkouts)
    .find(
      ({ machineId, checkout }) =>
        machineId === target.machineId &&
        checkout.path === target.checkout.path &&
        repositoryKey(checkout.identity) === repositoryKey(target.checkout.identity),
    );
}

const pull = Effect.fn("pull")(function* (target: MachineCheckout) {
  const dispatcher = yield* ActionDispatcher;
  const activity = yield* ActivityFeed;

  const batchId = yield* dispatcher.start(
    {
      _tag: "Pull",
      targets: [
        {
          machineId: target.machineId,
          path: target.checkout.path,
          repositoryKey: repositoryKey(target.checkout.identity),
        },
      ],
      scope: { _tag: "Checkout", machineId: target.machineId, path: target.checkout.path },
    },
    null,
  );

  return yield* activity.watchBatch(batchId, { role: "admin" }).pipe(
    Stream.map(({ runs }) => runs[0]?.run.state),
    Stream.filter((state) => state?._tag === "Finished"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("10 seconds"),
  );
});

describe("DemoFleet", () => {
  beforeAll({ timeout: 120_000 }, () => demo.context());
  afterAll(() => demo.dispose());

  test(
    "reports every demo machine and its repositories through the agent protocol",
    demoTest(() =>
      Effect.gen(function* () {
        const fleet = yield* fleetWhere(fullyReported);

        assert.deepEqual(
          fleet.machines.map(machineLabel),
          demoMachines.map((machine) => machine.prettyName ?? machine.hostname),
        );
        assert.greaterThan(fleet.archive.length, 0);
      }),
    ),
  );

  test(
    "fast-forwards a checkout that is behind and refuses one with changes",
    demoTest(() =>
      Effect.gen(function* () {
        const fleet = yield* fleetWhere(fullyReported);

        const behind = find(fleet, (entry) => {
          const state = upstreamOf(entry);

          return (
            state !== null &&
            state.changed === 0 &&
            (state.upstream?.behind ?? 0) > 0 &&
            (state.upstream?.ahead ?? 0) === 0
          );
        });

        const commits = upstreamOf(behind)?.upstream?.behind;

        assert(commits !== undefined);

        assert.match(yield* pull(behind), {
          outcome: {
            _tag: "Succeeded",
            result: {
              _tag: "FastForwarded",
              commits: (pulled: unknown) => typeof pulled === "number" && pulled >= commits,
            },
          },
        });

        const after = yield* fleetWhere((next) => {
          const entry = current(next, behind);

          return entry !== undefined && upstreamOf(entry)?.upstream?.behind === 0;
        });

        assert(current(after, behind) !== undefined);

        const changed = find(after, (entry) => {
          const state = upstreamOf(entry);

          return state !== null && state.operation === null && state.changed > 0;
        });

        const files = upstreamOf(changed)?.changed;

        assert(files !== undefined);
        assert.match(yield* pull(changed), {
          outcome: { _tag: "Skipped", reason: { _tag: "UncommittedChanges", files } },
        });
      }),
    ),
  );

  test(
    "mobile access needs consent and the matching verifier, works once and ends on sign-out",
    demoTest(() =>
      Effect.gen(function* () {
        const { url } = yield* openDashboard;
        const { userId: owner } = yield* DemoVisitor;
        const sql = yield* SqlClient.SqlClient;
        const other = randomUUID();
        const secret = randomBytes(32).toString("base64url");
        const now = yield* DateTime.now;

        const setup =
          "# AGENTS.md instructions\n<INSTRUCTIONS>" +
          "Read this. ".repeat(900) +
          "</INSTRUCTIONS>\n";

        yield* sql`update history_events set body=${setup} || body
          where owner=${owner} and kind='user' and body not like '%[T3 Code:%'`;

        yield* sql`insert into history_events(owner,session,ordinal,kind,body,details,prompt)
          select owner,session,ordinal,case when ordinal<=1229 then 'assistant' else 'developer' end,
            'Delivery ' || ordinal, '{}',false
          from retained_history_sessions cross join generate_series(1000,2229) as ordinal
          where owner=${owner} and title like 'Update the webhook guide%'`;

        yield* sql`insert into history_events(owner,session,ordinal,kind,body,details,prompt)
          select owner,session,ordinal,'user',body,'{}',true
          from retained_history_sessions cross join (values
            (998,'    return delivery;'),
            (999,${wrappedForDeepSeek("Keep the delivery receipt.")})
          ) as prompts(ordinal,body)
          where owner=${owner} and title like 'Update the webhook guide%'`;

        const cutoff = DateTime.formatIsoDateUtc(DateTime.subtract(now, { days: 30 }));
        yield* sql`update machine_groups set icon='logo:docker' where name='Workstations'`;
        yield* sql`update project_appearance set icon='device:mac-mini' where owner=${owner}`;
        yield* sql`update directory_groups set icon='logo:git' where owner=${owner}`;
        yield* FleetFeed.use((feed) => feed.invalidate);
        const collector = randomUUID();
        yield* sql`insert into claude_collection(owner,machine,observed_at)
          values (${owner},${collector},${DateTime.formatIso(now)})`;
        yield* sql`update history_sessions set claude_collector=${collector}
          where owner=${owner} and session=(
            select session from history_usage where owner=${owner} order by start limit 1
          )`;

        yield* sql`insert into users(id,email,display_name,role,created_at)
          values (${other},'mobile@lilypad.example','Sam','user',${DateTime.formatIso(now)})`;
        yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at)
          values (${mobileSessionHash(url, secret)},${other},${DateTime.formatIso(now)},${DateTime.formatIso(DateTime.add(now, { hours: 1 }))})`;
        yield* Effect.promise(async (signal) => {
          const request = (path: string, options: RequestInit = {}) =>
            fetch(`${url}/mobile/v1/${path}`, { ...options, signal, redirect: "manual" });

          const discovery = await fetch(`${url}/mobile/v1`, { signal });
          const features = decodeFeatures(await discovery.json()).features;
          assert(features.includes("liveReadings"));
          assert(features.includes("sandboxes"));
          assert(features.includes("library"));
          assert(features.includes("libraryEdits"));
          assert(!features.includes("notifications"));

          assert.equal((await request("notifications")).status, 404);
          const verifier = randomBytes(32).toString("base64url");
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          const state = randomBytes(32).toString("base64url");

          const consent = (origin: string, user: string, scope = "mobile-read") =>
            request("authorize", {
              method: "POST",
              headers: { origin },
              body: new URLSearchParams({ owner: user, challenge, state, scope }),
            });

          assert.equal((await consent("https://other.example", owner)).status, 400);
          assert.equal((await consent(url, randomUUID())).status, 400);
          assert.equal((await consent(url, owner, "fleet")).status, 400);
          const answer = await consent(url, owner);
          assert.equal(answer.status, 303);
          const callback = new URL(answer.headers.get("location") ?? "");
          assert.equal(callback.protocol, "dev.fleetfrog.app:");
          assert.equal(callback.pathname, "/connected");
          assert.equal(callback.searchParams.get("iss"), url);
          assert.equal(callback.searchParams.get("state"), state);

          const exchange = (proof: string, device?: string) =>
            request("token", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                code: callback.searchParams.get("code"),
                verifier: proof,
                device,
              }),
            });

          assert.equal((await exchange(state)).status, 400);
          assert.equal((await exchange(verifier, "x".repeat(101))).status, 400);
          const replies = await Promise.all([exchange(verifier), exchange(verifier)]);
          assert.deepEqual(
            replies.map((r) => r.status).toSorted((a, b) => a - b),
            [200, 400],
          );

          const tokenBody = await replies.find((r) => r.ok)?.json();
          const access = decodeAccess(tokenBody);
          assert.deepEqual(tokenBody, { token: access.token });

          const headers = { authorization: "Bearer " + access.token };
          assert.equal((await request("fleet")).status, 401);
          assert.equal(
            (await request("fleet", { headers: { cookie: "fleetfrog_session=" + access.token } }))
              .status,
            401,
          );
          const fleet = await request("fleet", { headers });
          assert.equal(fleet.status, 200);
          assert.equal(fleet.headers.get("cache-control"), "no-store");

          const expiresAt = fleet.headers.get("fleetfrog-expires-at");
          assert(expiresAt);
          assert.match(expiresAt, /T23:59:59.999Z$/u);
          assert.equal((await request("sign-in")).status, 401);
          const signIn = await request("sign-in", { headers });
          assert.equal(signIn.headers.get("cache-control"), "no-store");
          assert.deepEqual(await signIn.json(), {
            accountId: owner,
            expiresAt,
            canOrganizeLibrary: false,
          });

          const snapshot = decodeSnapshot(await fleet.json());

          assert.equal(snapshot.machines.length, demoMachines.length);
          assert.equal(snapshot.groups[0]?.name, "Workstations");
          assert(snapshot.groups[0]?.icon?.startsWith("data:image/png;base64,iVBOR"));
          const laptop = snapshot.machines.find((machine) => machine.name === "MacBook Pro");
          assert.equal(laptop?.picture, "macbook");
          assert(snapshot.machines.some((machine) => machine.repoProblems !== null));
          assert.equal(laptop?.groupId, snapshot.groups[0]?.id);
          assert.greaterThan(snapshot.stats.cpuCores.total ?? 0, 0);
          assert.greaterThan(snapshot.alerts.length, 0);
          assert.equal(snapshot.requests[0]?.action, "Mark a problem as not worth fixing");

          const read = async <A>(path: string, schema: Schema.Decoder<A>) => {
            assert.equal((await request(path)).status, 401);
            const response = await request(path, { headers });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get("cache-control"), "no-store");

            return Schema.decodeUnknownSync(schema)(await response.json());
          };

          assert(laptop !== undefined);
          const history = await read(`machines/${laptop.id}/day`, MobileReadingsV1);
          assert.greaterThan(history.readings.length, 0);
          const sample = history.readings[0];
          assert(sample);
          assert.deepEqual(Object.keys(sample).toSorted(), [
            "at",
            "cpu",
            "gpu",
            "memory",
            "temperature",
          ]);
          const detailed = await read(`machines/${laptop.id}/day?network=1`, MobileReadingsV1);
          assert(
            detailed.readings.some(
              (reading) =>
                reading.receivedBytesPerSecond !== undefined &&
                reading.sentBytesPerSecond !== undefined,
            ),
          );
          assert.equal(laptop.repoProblems, laptop.repositories.length);
          assert.greaterThan(laptop.repositories.length, 0);
          assert.equal((await request(`machines/${laptop.id}/year`, { headers })).status, 404);
          const usage = await read("usage", MobileUsageV1);
          assert.greaterThan(usage.daily.length, 0);
          assert.greaterThan(usage.tokens, 0);
          const brisbane = await request("usage?timeZone=Australia%2FBrisbane", { headers });
          const raw = await brisbane.json();
          const local = decodeUsage(raw);

          assert.deepEqual(raw, local);
          assert.greaterThan(local.tokens, 0);
          assert(local.daily.every(({ day }) => day <= local.through));
          assert(local.previous.tokens >= 0);
          assert.deepEqual(Object.keys(local).toSorted(), [
            "agents",
            "cost",
            "daily",
            "plans",
            "previous",
            "sessions",
            "through",
            "tokens",
            "uncounted",
            "unpriced",
          ]);

          assert.deepEqual(Object.keys(local.agents[0] ?? {}).toSorted(), [
            "cost",
            "sessions",
            "tokens",
            "tool",
            "unpriced",
          ]);
          assert.deepEqual(Object.keys(local.daily[0] ?? {}).toSorted(), [
            "cost",
            "day",
            "tokens",
            "tool",
            "unpriced",
          ]);
          assert.deepEqual(Object.keys(local.previous).toSorted(), ["cost", "tokens", "unpriced"]);
          assert.deepEqual(Object.keys(local.plans[0] ?? {}).toSorted(), [
            "account",
            "plan",
            "readAt",
            "tool",
            "windows",
          ]);
          assert.deepEqual(Object.keys(local.plans[0]?.windows[0] ?? {}).toSorted(), [
            "minutes",
            "name",
            "remaining",
            "resetsAt",
          ]);

          const period = "usage/period?timeZone=Australia%2FBrisbane";
          const dates = `&from=${addDays(local.through, -6)}&to=${local.through}`;

          for (const by of ["agent", "project", "model"]) {
            const report = await read(period + dates + "&by=" + by, MobileUsagePeriodV1);
            assert.equal(report.tokens, local.tokens);
            assert.equal(report.cost, local.cost);
            assert.equal(report.unpriced, local.unpriced);
            assert.equal(report.previous.tokens, local.previous.tokens);
            assert.equal(report.previous.from, addDays(local.through, -13));
            assert.equal(report.previous.to, addDays(local.through, -7));
            assert.equal(
              report.groups.reduce((sum, item) => sum + item.tokens, 0),
              report.tokens,
            );
            assert.equal(
              report.series.reduce((sum, item) => sum + item.tokens, 0),
              report.tokens,
            );
            assert(report.groups.some((item) => item.label));
          }

          const comparison = await request(
            `usage/period?timeZone=UTC&by=agent&from=${cutoff}&to=${cutoff}`,
            { headers },
          );

          const periodResponse = await comparison.json();
          const totals = decodePeriod(periodResponse);

          assert.deepEqual(periodResponse, totals);
          assert.match(totals, {
            uncounted: local.uncounted,
            claudeUsageMayBeIncompleteBefore: null,
            previous: { claudeUsageMayBeIncompleteBefore: cutoff },
          });
          assert.equal(Object.hasOwn(totals.previous, "uncounted"), false);

          const single = await read(
            "usage/period?timeZone=GMT%2B05%3A30&by=model&from=2024-03-01&to=2024-03-01",
            MobileUsagePeriodV1,
          );

          assert.equal(single.previous.from, "2024-02-29");
          assert.equal(single.previous.to, "2024-02-29");

          for (const query of [
            dates,
            dates + "&by=branch",
            "&by=model&from=2026-02-29&to=2026-03-01",
            "&by=project&from=2026-04-02&to=2026-04-01",
          ]) {
            assert.equal((await request(period + query, { headers })).status, 404);
          }

          const older = await read("usage?timeZone=Asia%2FCalcutta", MobileUsageV1);
          const kolkata = await read("usage?timeZone=Asia%2FKolkata", MobileUsageV1);
          assert.deepEqual(older.daily, kolkata.daily);
          assert.equal((await request("usage?timeZone=Unknown", { headers })).status, 404);
          const limits = await read("limits", MobileLimitsV1);
          const again = await read("limits", MobileLimitsV1);
          const codex = limits.plans.find(({ tool }) => tool === "codex");
          const weekly = codex?.windows.find(({ name }) => name === null);

          assert.equal(codex?.provider, "Codex");
          assert(weekly?.startsAt && weekly.resetsAt);
          assert.equal(weekly.remaining, 24);
          assert.equal(Date.parse(weekly.resetsAt) - Date.parse(weekly.startsAt), 7 * 86_400_000);
          assert(weekly.pace?.runsOutAt);
          assert.lessThan(Date.parse(weekly.pace.runsOutAt), Date.parse(weekly.resetsAt));
          assert.deepEqual(
            limits.plans.map(({ id }) => id),
            again.plans.map(({ id }) => id),
          );
          assert.equal(new Set(limits.plans.map(({ id }) => id)).size, limits.plans.length);

          const recent = await read("sessions", MobileSessionsV1);
          const [first] = recent.sessions;
          assert(first !== undefined);

          const conversation = await read("sessions/" + first.id + "/0", MobileConversationV1);

          assert.greaterThan(conversation.messages.length, 0);
          const wrapped = conversation.messages.find((item) => item.speaker === "user");
          assert(wrapped);
          assert(wrapped.blocks?.length);
          assert(!JSON.stringify(wrapped).includes("Read this."));
          assert.equal(wrapped.truncated, false);
          const blocks = conversation.messages.flatMap((message) => message.blocks ?? []);
          assert(blocks.some((block) => block.kind === "table"));
          assert(blocks.some((block) => block.marker === "•" && block.depth === 2));
          assert.equal((await request("sessions/not-a-session/0", { headers })).status, 404);
          assert.equal((await request("sessions/" + randomUUID() + "/0", { headers })).status, 404);
          const work = await read("projects", MobileProjectsV1);
          assert(work.groups[0]?.icon?.startsWith("data:image/png;base64,iVBOR"));
          assert(
            work.projects.some((item) => item.icon?.startsWith("data:image/png;base64,iVBOR")),
          );
          const project = work.projects.find(({ name }) => name === "Lilypad");
          assert(project !== undefined);
          const details = await read("projects/" + project.id, MobileProblemsV1);
          assert.equal(details.problems.length, project.problems);

          assert.equal((await request("projects/" + randomUUID(), { headers })).status, 404);
          const otherAccount = { headers: { authorization: "Bearer " + secret } };
          const otherLimits = await request("limits", otherAccount);
          assert.deepEqual(await otherLimits.json(), { plans: [] });
          const otherUsage = await request(period + dates + "&by=project", otherAccount);
          assert.match(await otherUsage.json(), { groups: [], series: [], tokens: 0 });
          assert.equal((await request("sessions/" + first.id + "/0", otherAccount)).status, 404);
          assert.equal((await request("projects/" + project.id, otherAccount)).status, 404);
          const base = "projects/" + project.id;
          const overview = await read(base + "/overview", MobileProjectOverviewV1);
          assert.equal(overview.counts.repositories, project.repositories);
          assert.equal(overview.counts.openProblems, project.problems);
          assert.deepEqual(
            overview.openProblem,
            details.problems[0] ? { ...details.problems[0], status: "open" } : null,
          );
          const all = await read(base + "/problems", MobileProblemPageV1);
          assert.equal(all.total, overview.counts.problems);
          const opened = await read(base + "/problems?status=open", MobileProblemPageV1);
          assert.equal(opened.total, project.problems);
          assert.deepEqual(opened.rows[0] ?? null, overview.openProblem);
          assert(opened.rows.every(({ status }) => status === "open"));
          const fixes = await read(base + "/workarounds", MobileProblemPageV1);
          assert.equal(fixes.total, overview.counts.workarounds);
          assert(fixes.rows.every(({ workaround }) => workaround !== null));
          const end = await read(base + "/problems?page=100", MobileProblemPageV1);
          assert.deepEqual(end, { total: all.total, rows: [] });
          const repos = await read(base + "/repos", MobileRepositoriesV1);
          assert.equal(repos.total, project.repositories);
          const api = "remote:github.com/lilypad-hq/api";
          assert.equal(details.links.find(({ label }) => label === api)?.detail, "API");
          assert.equal(repos.rows.find(({ repository }) => repository === api)?.purpose, "API");
          const copies = await read(`machines/${laptop.id}/repos`, MobileRepositoriesV1);
          assert.greaterThan(copies.total, 0);
          assert(copies.rows.some(({ repository }) => repository === api));
          assert(copies.rows.every((row) => !Object.hasOwn(row, "purpose")));
          assert(
            copies.rows.every((row) =>
              row.copies.every(({ machineId }) => machineId === laptop.id),
            ),
          );
          const scoped = await read(base + "/pull-requests", MobilePullRequestsV1);
          assert.equal(overview.counts.pullRequests, scoped.partial ? null : scoped.total);
          assert(
            scoped.rows.every((row) =>
              repos.rows.some(({ repository }) => row.repository === repository),
            ),
          );
          assert.equal((await request(base + "/problems?status=invalid", { headers })).status, 404);
          assert.equal((await request(base + "/repos?page=-1", { headers })).status, 404);

          for (const path of ["overview", "repos", "problems", "workarounds", "pull-requests"]) {
            assert.equal((await request(base + "/" + path, otherAccount)).status, 404);
          }

          const pulls = await read("pull-requests", MobilePullRequestsV1);
          assert(
            pulls.rows.every((row) => row.repository === undefined && row.openedAt === undefined),
          );
          const oldRow = pulls.rows.find((row) => row.copies.length > 0);
          assert(oldRow);
          assert.deepEqual(
            Object.keys(oldRow)
              .filter((key) => key !== "actions")
              .toSorted(),
            [
              "additions",
              "author",
              "branch",
              "checks",
              "copies",
              "deletions",
              "draft",
              "label",
              "number",
              "section",
              "stale",
              "status",
              "title",
              "updatedAt",
              "url",
            ],
          );
          assert.deepEqual(Object.keys(oldRow.copies[0] ?? {}).toSorted(), [
            "machine",
            "session",
            "state",
          ]);
          const extended = await read("pull-requests?filter=all", MobilePullRequestsV1);
          assert.equal(extended.total, pulls.total);
          assert(
            extended.rows.every(
              (row) => row.repository && row.readAt && row.openedAt !== undefined,
            ),
          );
          const review = await read("pull-requests?filter=review", MobilePullRequestsV1);
          assert.greaterThan(review.total, 0);
          assert(review.rows.every(({ section }) => section === "review"));
          const searched = await read("pull-requests?q=unmatched-zz-lilypad", MobilePullRequestsV1);
          assert.equal(searched.total, 0);
          assert.equal((await request("pull-requests?filter=invalid", { headers })).status, 404);
          const sections = pulls.rows.map((row) => row.section);
          assert.deepEqual(
            sections.filter((section, index) => section !== sections[index - 1]),
            ["review", "opened", "other"],
          );

          const linked = pulls.rows
            .find((row) => row.number === 1284)
            ?.copies.find((copy) => copy.session)?.session;

          assert(linked);
          const thread = await read("sessions/" + linked.id + "/0", MobileConversationV1);
          const [prompt] = thread.messages;
          assert(prompt);
          assert(prompt.senderTool || prompt.sender);
          assert(!prompt.text.includes("[T3 Code:"));
          assert(!JSON.stringify(prompt.blocks).includes("[T3 Code:"));
          const filtered = await read("sessions?tool=codex", MobileSessionsV1);
          assert.greaterThan(filtered.sessions.length, 0);
          assert(filtered.sessions.every((row) => row.tool === "codex"));
          assert.equal((await request("sessions?tool=invalid", { headers })).status, 404);
          assert(prompt.text.includes("webhook"));
          const code = thread.messages.find((message) => message.ordinal === 998);
          assert.equal(code?.text, "    return delivery;");
          const person = thread.messages.find((message) => message.ordinal === 999);
          assert(person);
          assert.equal(person.sender, undefined);
          assert.equal(person.text, "Keep the delivery receipt.");
          assert.equal(person.truncated, false);
          assert.equal(person.blocks?.[0]?.spans[0]?.text, "Keep the delivery receipt.");
          assert.equal(thread.canJump, true);
          const ending = "sessions/" + linked.id + "/ending/";
          assert.equal((await request(ending + "latest", otherAccount)).status, 404);
          assert.equal((await request(ending + "-1", { headers })).status, 404);
          const tail = await read(ending + "latest", MobileConversationV1);
          assert.equal(tail.messages.at(-1)?.text, "Delivery 1229");
          assert(tail.previous === 1029);
          assert.equal(tail.next, null);
          const earlier = await read(ending + String(tail.previous), MobileConversationV1);
          assert.equal(earlier.previous, null);
          assert.deepEqual(
            [...earlier.messages, ...tail.messages].flatMap((item) =>
              item.ordinal >= 1000 ? [item.ordinal] : [],
            ),
            Array.from({ length: 230 }, (_, i) => 1000 + i),
          );
          assert.equal((await read("pull-requests?page=1", MobilePullRequestsV1)).rows.length, 0);
          assert.equal((await request("pull-requests?page=-1", { headers })).status, 404);
          assert.equal((await request("live")).status, 401);
          assert.equal((await request("sandboxes", otherAccount)).status, 404);
          const sandboxes = await read("sandboxes", MobileSandboxesV1);
          assert.deepEqual(sandboxes, { count: 0, providers: [] });
          const live = await request("live", { headers });
          assert.equal(live.status, 200);
          assert.equal(live.headers.get("fleetfrog-expires-at"), expiresAt);
          assert(live.headers.get("content-type")?.includes("application/x-ndjson"));
          assert(live.body);
          const stream = live.body.pipeThrough(new TextDecoderStream()).getReader();
          let pending = "";
          let received = false;

          while (!received) {
            const part = await stream.read();
            assert(!part.done);
            const lines = (pending + part.value).split("\n");
            pending = lines.pop() ?? "";

            for (const line of lines) {
              const batch = decodeLive(line);
              assert(
                batch.changed.every(({ machineId }) =>
                  snapshot.machines.some(({ id }) => id === machineId),
                ),
              );
              received ||= batch.changed.some(({ cpu, stopped }) => !stopped && cpu !== null);
            }
          }

          assert.equal((await request("logout", { method: "POST", headers })).status, 204);
          await stream.closed;
          assert.equal((await request("fleet", { headers })).status, 401);
        });
      }),
    ),
  );

  test(
    "only an explicit device disconnect tells the app to remove saved files",
    demoTest(() =>
      Effect.gen(function* () {
        const { url } = yield* openDashboard;
        const { userId: owner } = yield* DemoVisitor;
        const sql = yield* SqlClient.SqlClient;
        const id = randomUUID();
        const secret = randomBytes(32).toString("base64url");
        const hash = mobileSessionHash(url, secret);
        const now = yield* DateTime.now;

        const request = (path: string) =>
          Effect.promise((signal) =>
            fetch(url + "/mobile/v1/" + path, {
              signal,
              headers: { authorization: "Bearer " + secret },
            }),
          );

        yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at,device_id,device_label)
          values (${hash},${owner},${DateTime.formatIso(now)},${DateTime.formatIso(DateTime.add(now, { days: 1 }))},${id},'Phone')`;
        yield* disconnectDevice(owner, id);

        const paths = ["fleet", "sign-in", "live"];

        for (const path of paths) {
          const response = yield* request(path);
          assert.equal(response.status, 401);
          assert.equal(response.headers.get("fleetfrog-sign-in"), "disconnected");
          assert.equal(response.headers.get("cache-control"), "no-store");
          assert.equal(yield* Effect.promise(() => response.text()), "");
        }

        yield* sql`update disconnected_devices set expires_at='2000-01-01T00:00:00.000Z' where token_hash=${hash}`;

        for (const path of paths) {
          const expired = yield* request(path);
          assert.equal(expired.status, 401);
          assert.equal(expired.headers.get("fleetfrog-sign-in"), null);
        }
      }),
    ),
  );

  test(
    "only a separately authorised phone can subscribe and replace its notification choices",
    liveEffect(() =>
      Effect.gen(function* () {
        const { userId: owner } = yield* DemoVisitor;
        const url = HttpServer.formatAddress((yield* HttpServer.HttpServer).address);
        const sql = yield* SqlClient.SqlClient;
        const other = UserId.make(randomUUID());
        const secret = randomBytes(32).toString("base64url");
        const now = yield* DateTime.now;
        yield* sql`insert into users(id,email,display_name,role,created_at)
          values (${other},'other@example.test','Other','user',${DateTime.formatIso(now)})`;
        yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at,notification_consent)
          values (${mobileSessionHash(url, secret)},${other},gen_random_uuid(),'Phone',${DateTime.formatIso(now)},${DateTime.formatIso(DateTime.add(now, { hours: 1 }))}, true)`;

        const phone = yield* Effect.promise(async (signal) => {
          const request = (path: string, options: RequestInit = {}) =>
            fetch(url + "/mobile/v1" + path, { ...options, signal, redirect: "manual" });

          assert.match(await (await fetch(url + "/auth/session", { signal })).json(), {
            mobileNotifications: true,
          });
          const features = decodeFeatures(await (await request("")).json()).features;
          assert(features.includes("notifications"));
          assert(features.includes("liveReadings"));
          assert(features.includes("usagePeriods"));
          assert(features.includes("projectPages"));
          assert(features.includes("pullRequestDetails"));
          assert.equal((await request("/notifications")).status, 401);
          assert.equal((await request("/notifications", { method: "POST" })).status, 401);

          const connect = async (allow: boolean) => {
            const verifier = randomBytes(32).toString("base64url");
            const challenge = createHash("sha256").update(verifier).digest("base64url");

            const answer = await request("/authorize", {
              method: "POST",
              headers: { origin: url },
              body: new URLSearchParams({
                owner,
                challenge,
                scope: "mobile-read",
                state: verifier,
                ...(allow && { notifications: "1" }),
              }),
            });

            const code = new URL(answer.headers.get("location") ?? "").searchParams.get("code");

            const token = await request("/token", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ code, verifier }),
            });

            const headers = {
              authorization: "Bearer " + decodeAccess(await token.json()).token,
              "content-type": "application/json",
            };

            return {
              read: () => request("/notifications", { headers }),
              save: (data: unknown) =>
                request("/notifications", { headers, method: "POST", body: JSON.stringify(data) }),
              logout: () => request("/logout", { headers, method: "POST" }),
            };
          };

          const old = await connect(false);
          const enabled = await connect(true);

          const options = {
            approvals: true,
            resets: false,
            route: randomUUID(),
            token: "aa".repeat(32),
            environment: "production",
            timeZone: "Australia/Brisbane",
          };

          assert.equal((await old.save(options)).status, 403);

          for (const change of [
            { token: "not hex" },
            { route: "bad" },
            { timeZone: "No/Place" },
            { environment: "other" },
          ]) {
            assert.equal((await enabled.save({ ...options, ...change })).status, 400);
          }

          const checkRenewal = (response: Response) =>
            assert.match(response.headers.get("fleetfrog-expires-at") ?? "", /T23:59:59.999Z$/u);

          const saved = await enabled.save(options);
          assert.equal(saved.status, 204);
          checkRenewal(saved);
          const subscription = await enabled.read();
          checkRenewal(subscription);
          assert.deepEqual(await subscription.json(), {
            allowed: true,
            approvals: true,
            resets: false,
          });
          assert.deepEqual(await (await old.read()).json(), {
            allowed: false,
            approvals: false,
            resets: false,
          });
          assert.equal(
            (await enabled.save({ ...options, token: "cc".repeat(32), resets: true })).status,
            204,
          );
          assert.deepEqual(await (await enabled.read()).json(), {
            allowed: true,
            approvals: true,
            resets: true,
          });
          const replacement = await connect(true);
          const samePhone = { ...options, token: "cc".repeat(32), route: randomUUID() };
          assert.equal(
            (await replacement.save({ ...samePhone, environment: "sandbox" })).status,
            204,
          );
          assert.match(await (await enabled.read()).json(), { approvals: true, resets: true });
          assert.equal((await replacement.save(samePhone)).status, 204);
          assert.match(await (await enabled.read()).json(), { approvals: false, resets: false });
          assert.match(await (await replacement.read()).json(), { approvals: true, resets: false });
          const disabled = await replacement.save({ approvals: false, resets: false });
          assert.equal(disabled.status, 204);
          checkRenewal(disabled);
          assert.match(await (await replacement.read()).json(), {
            approvals: false,
            resets: false,
          });
          assert.equal((await replacement.save({ ...samePhone, resets: true })).status, 204);

          const switched = await request("/notifications", {
            method: "POST",
            headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
            body: JSON.stringify({ ...samePhone, route: randomUUID() }),
          });

          assert.equal(switched.status, 204);
          checkRenewal(switched);
          assert.match(await (await replacement.read()).json(), {
            approvals: false,
            resets: false,
          });
          await replacement.logout();
          assert.deepEqual(await (await enabled.read()).json(), {
            allowed: true,
            approvals: false,
            resets: false,
          });
          await enabled.logout();
          const signedOut = await enabled.save(options);
          assert.equal(signedOut.status, 401);
          assert.equal(signedOut.headers.get("fleetfrog-sign-in"), null);
          await old.logout();

          return samePhone;
        });

        assert.deepEqual(
          yield* sql`select user_id from dashboard_sessions join mobile_notifications using(device_id) where destination is not null`,
          [{ user_id: other }],
        );

        const deviceId = randomUUID();
        const reconnect = randomBytes(32).toString("base64url");
        const history = { day: DateTime.formatIsoDate(now), count: 3, covered: [randomUUID()] };
        const sent = JSON.stringify({ approvals: history, resets: history });
        yield* sql`update mobile_notifications set sent=${sent}`;
        yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at,notification_consent)
          select ${mobileSessionHash(url, reconnect)},user_id,${deviceId},device_label,created_at,expires_at,true
          from dashboard_sessions where token_hash=${mobileSessionHash(url, secret)}`;

        const response = yield* Effect.promise((signal) =>
          fetch(url + "/mobile/v1/notifications", {
            signal,
            method: "POST",
            headers: { authorization: "Bearer " + reconnect, "content-type": "application/json" },
            body: JSON.stringify({ ...phone, route: randomUUID() }),
          }),
        );

        assert.equal(response.status, 204);
        assert.deepEqual(yield* sql`select sent from mobile_notifications`, [{ sent }]);
        yield* disconnectDevice(other, deviceId);

        for (const method of ["GET", "POST"]) {
          const ended = yield* Effect.promise((signal) =>
            fetch(url + "/mobile/v1/notifications", {
              signal,
              method,
              headers: { authorization: "Bearer " + reconnect },
            }),
          );

          assert.equal(ended.status, 401);
          assert.equal(ended.headers.get("fleetfrog-sign-in"), "disconnected");
          assert.equal(ended.headers.get("cache-control"), "no-store");
          assert.equal(yield* Effect.promise(() => ended.text()), "");
        }
      }).pipe(
        Effect.provide(
          HttpRouter.serve(Layer.merge(AuthRoutes, MobileRoutes), { disableLogger: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
            Layer.provide(
              Layer.succeed(PhonePush)({ send: () => Effect.succeed("accepted" as const) }),
            ),
            Layer.provide(VisitorSignedIn),
            Layer.provideMerge(DemoVisitor.layer),
            Layer.provide(StoredServices),
            Layer.provide(configuredStore),
            Layer.provideMerge(TestDatabase),
            Layer.provide(config),
          ),
        ),
      ),
    ),
  );

  test(
    "a phone connected to organise the Library can't use the dashboard's other actions",
    demoTest(() =>
      Effect.gen(function* () {
        const { url } = yield* openDashboard;
        const { userId: owner } = yield* DemoVisitor;
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier).digest("base64url");

        const request = (path: string, options: RequestInit) =>
          Effect.promise((signal) =>
            fetch(`${url}/mobile/v1/${path}`, { ...options, signal, redirect: "manual" }),
          );

        const answer = yield* request("authorize", {
          method: "POST",
          headers: { origin: url },
          body: new URLSearchParams({
            owner,
            challenge,
            state: verifier,
            scope: "mobile-organize",
          }),
        });

        const code = new URL(answer.headers.get("location") ?? "").searchParams.get("code");

        const exchanged = yield* request("token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, verifier }),
        });

        const { token } = decodeAccess(yield* Effect.promise(() => exchanged.json()));
        const headers = { authorization: "Bearer " + token };
        const signIn = yield* request("sign-in", { headers });
        assert.match(yield* Effect.promise(() => signIn.json()), { canOrganizeLibrary: true });

        const client = yield* makeClient({ url, headers });
        const item = randomUUID();

        const refused = [
          yield* Effect.flip(client("EraseFromLibrary", { item, version: null })),
          yield* Effect.flip(client("LibraryTrash", {})),
          yield* Effect.flip(
            client("OrganizeLibrary", {
              change: randomUUID(),
              steps: [{ _tag: "Trash", id: item }],
            }),
          ),
        ];

        assert(refused.every(({ _tag }) => _tag === "Denied"));
        assert.equal((yield* request("logout", { method: "POST", headers })).status, 204);
        assert.equal((yield* request("sign-in", { headers })).status, 401);
      }),
    ),
  );

  test(
    "a former admin cannot see pending container requests on mobile",
    demoTest(() =>
      Effect.gen(function* () {
        const { userId: owner } = yield* DemoVisitor;
        const sql = yield* SqlClient.SqlClient;
        const ids: string[] = [randomUUID(), randomUUID()];
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (const [index, action] of ["CleanContainers", "UpdateService"].entries()) {
              yield* sql`insert into approval_requests
                (id,owner,client,action,target,name,input_json,seen_json,asked_revision,expires_at)
                values (${ids[index]},${owner},${demoClientId},${action},'target','service','{}','[]','v1',now()+interval '1 hour')`;
            }

            const admin = yield* mobileFleet({ owner, role: "admin" });
            const user = yield* mobileFleet({ owner, role: "user" });
            assert.equal(admin.requests.filter((row) => ids.includes(row.id)).length, 2);
            assert(!user.requests.some((row) => ids.includes(row.id)));
            yield* sql`delete from approval_requests where ${sql.in("id", ids)}`;
          }),
        );
      }),
    ),
  );

  test(
    "mobile machines show their chosen icon and nothing serves another picture",
    demoTest(() =>
      Effect.gen(function* () {
        const { url } = yield* openDashboard;
        const { userId: owner } = yield* DemoVisitor;
        const sql = yield* SqlClient.SqlClient;
        const machines = yield* MachineStore;
        const secret = randomBytes(32).toString("base64url");
        const now = yield* DateTime.now;
        yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at)
          values (${mobileSessionHash(url, secret)},${owner},${DateTime.formatIso(now)},${DateTime.formatIso(DateTime.add(now, { hours: 1 }))})`;

        const request = (address: string, signedIn = true) =>
          Effect.promise((signal) =>
            fetch(url + address, {
              signal,
              headers: signedIn ? { authorization: "Bearer " + secret } : {},
            }),
          );

        const [first, second] = (yield* mobileFleet({ owner, role: "admin" })).machines;
        assert(first && second);

        const choose = Effect.fnUntraced(function* (icon: MachineIconChoice | null) {
          yield* machines.setIcon({ machineId: first.id, icon });
          yield* FleetFeed.use((feed) => feed.invalidate);
          const reply = yield* request("/mobile/v1/fleet");
          const fleet = decodeSnapshot(yield* Effect.promise(() => reply.json()));
          const machine = fleet.machines.find(({ id }) => id === first.id);
          assert(machine);

          return machine;
        });

        const guessed = yield* choose(null);
        assert(!("icon" in guessed) && !("iconUrl" in guessed));

        const drawing = yield* choose({ _tag: "Device", name: "nas-4" });
        assert.equal(drawing.picture, "nas-4");
        assert(!("icon" in drawing) && !("iconUrl" in drawing));

        const symbol = yield* choose({ _tag: "Symbol", name: "tree-pine" });
        assert.match(symbol, { icon: "tree-pine", picture: guessed.picture });
        assert(!("iconUrl" in symbol));

        const logo = yield* choose({ _tag: "Logo", name: "docker" });
        assert.equal(logo.picture, guessed.picture);
        assert(logo.iconUrl);
        assert.equal((yield* request(logo.iconUrl)).headers.get("content-type"), "image/png");

        const data = Uint8Array.of(0xff, 0xd8, 0xff, 7);

        const upload = yield* choose({
          _tag: "Upload",
          image: { mediaType: "image/jpeg", data },
        });

        assert(upload.iconUrl);
        const shown = yield* request(upload.iconUrl);
        assert.equal(shown.status, 200);
        assert.equal(shown.headers.get("content-type"), "image/jpeg");
        assert.equal(shown.headers.get("x-content-type-options"), "nosniff");
        assert.match(shown.headers.get("content-security-policy") ?? "", /sandbox/u);
        assert.deepEqual(new Uint8Array(yield* Effect.promise(() => shown.arrayBuffer())), data);
        assert.equal((yield* request(upload.iconUrl, false)).status, 401);

        const spare = "0".repeat(64);
        const inLibrary = "1".repeat(64);
        yield* sql`insert into machine_images(machine_id,id,media_type,data)
          values (${second.id},${spare},'image/png',${data})`;
        yield* sql`insert into library_icons(owner,sha256,data) values (${owner},${inLibrary},${data})`;
        assert.equal((yield* request("/mobile/v1/library/icons/image:" + inLibrary)).status, 200);

        for (const name of ["missing", spare, inLibrary, "image:" + inLibrary, "logo:missing"]) {
          const refused = yield* request("/mobile/v1/machine-icons/" + name);
          assert.equal(refused.status, 404, name);
          assert.equal(yield* Effect.promise(() => refused.text()), "");
        }

        yield* choose(null);
        assert.equal((yield* request(upload.iconUrl)).status, 404);
        yield* sql`delete from machine_images where id=${spare}`;
        yield* sql`delete from library_icons where sha256=${inLibrary}`;
      }),
    ),
  );

  test(
    "a visitor without an account sees projects and their sessions",
    demoTest(() =>
      Effect.gen(function* () {
        const { url, visitor } = yield* openDashboard;

        const session = yield* Effect.promise((signal) =>
          fetch(`${url}/auth/session`, { signal }).then((response) => response.json()),
        );

        assert.match(session, { _tag: "SignedIn", user: { displayName: "Kit", role: "admin" } });

        const { projects } = yield* visitor("ReadProjects", {});

        assert.greaterThan(projects.length, 0);

        assert.deepEqual(
          projects.filter(({ links }) => links.length === 0),
          [],
        );

        const counts = yield* visitor("SessionCounts", {});
        const withSessions = new Set(counts?.map(({ project }) => project));

        assert.deepEqual(
          withSessions,
          new Set([null, ...projects.map(({ projectId }) => projectId)]),
        );

        const { sessions } = yield* visitor("Sessions", {});
        const starters = new Set(sessions.map(({ startedBy }) => startedBy?.kind));

        assert.deepEqual(starters, new Set([undefined, "subagent", "app"]));
        assert(sessions.some(({ tool }) => tool === "deepseek"));
        assert(sessions.some(({ tool }) => tool === "grok-build"));
      }),
    ),
  );

  test(
    "a visitor sees failed calls, turns by agent and usage by project",
    demoTest(() =>
      Effect.gen(function* () {
        const { visitor } = yield* openDashboard;
        const now = yield* DateTime.now;

        const range = {
          from: DateTime.formatIsoDateUtc(DateTime.subtract(now, { days: 60 })),
          to: DateTime.formatIsoDateUtc(now),
          timeZone: "UTC",
        };

        const { calls, uncounted } = yield* visitor("FailedCalls", { ...range, limit: 10 });
        assert.deepEqual([...new Set(calls.map(({ outcome }) => outcome))], ["failed"]);
        assert.equal(uncounted, 0);

        const turns = yield* visitor("Activity", {
          ...range,
          count: "turns",
          by: "agent",
          limit: 10,
        });

        assert(turns.count === "turns");
        const byAgent = new Map(turns.groups.map((group) => [group.id, group]));
        assert.match(byAgent.get("claude-code"), { interrupted: 1, unknown: 0 });
        assert.match(byAgent.get("grok-build"), { turns: 1, finished: 1 });

        const { current: insights } = yield* visitor("Insights", range);
        assert(
          insights.tools.some(
            ({ failed, failure, timed }) => failed > 0 && failure !== null && timed >= 10,
          ),
        );
        assert(insights.models.some(({ priced, cost }) => priced >= 10 && cost !== null));
        const elapsed = insights.time.find(({ by }) => by === "total");
        assert(elapsed && elapsed.tools > 0 && elapsed.duration > elapsed.tools);

        const { total } = yield* visitor("Usage", { ...range, by: "project" });

        assert.greaterThan(total.cost ?? 0, 0);
        assert.equal(total.unpriced, 0);
      }),
    ),
  );

  test(
    "a visitor sees the plan limits once the agents report them",
    demoTest(() =>
      Effect.gen(function* () {
        const { visitor } = yield* openDashboard;

        const limits = yield* visitor("Limits", {}).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("50 millis"),
            until: (accounts) => accounts.length === 3,
          }),
          Effect.timeout("10 seconds"),
        );

        assert.deepEqual(
          limits.map(({ tool }) => tool),
          ["codex", "claude-code", "grok-build"],
        );
      }),
    ),
  );

  test(
    "a visitor sees published skills, a draft and what each machine installed",
    demoTest(() =>
      Effect.gen(function* () {
        const { visitor } = yield* openDashboard;

        const { published, draft, versions } = yield* visitor("ReadSkills", {});

        assert.equal(published?.number, 3);
        assert.deepEqual(
          published?.items.map(({ name }) => name),
          ["AGENTS.md", "CLAUDE.md", "checkout-forms", "demo-data", "frontend-polish"],
        );
        assert.deepEqual(
          versions.map(({ number, changed }) => [number, changed]),
          [
            [3, ["AGENTS.md", "demo-data"]],
            [2, ["checkout-forms", "frontend-polish"]],
            [1, ["AGENTS.md", "CLAUDE.md", "checkout-forms", "demo-data"]],
          ],
        );
        assert.deepEqual(
          draft.map(({ name }) => name),
          ["checkout-forms", "pull-request-notes"],
        );

        const machines = yield* visitor("ReadMachineSkills", {}).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("50 millis"),
            until: ({ reports }) => reports.length === 4,
          }),
          Effect.timeout("10 seconds"),
        );

        assert.deepEqual(
          machines.reports
            .flatMap(({ report }) => report.items)
            .filter(({ state }) => state._tag !== "Installed")
            .map(({ name, state }) => `${name} ${state._tag}`)
            .toSorted(),
          ["checkout-forms Edited", "demo-data InTheWay"],
        );
      }),
    ),
  );

  test(
    "a visitor can read the latest Library files and see the trash",
    demoTest(() =>
      Effect.gen(function* () {
        const { url, visitor } = yield* openDashboard;

        const { items } = yield* visitor("LibraryItems", {
          sort: { by: "saved", descending: true },
        });

        assert.deepEqual(new Set(items.map(({ kind }) => kind)), new Set(LibraryKind.literals));

        const [newest] = items;
        assert(newest);
        assert.match(newest, { version: 2, source: { tool: "claude-code" } });

        const file = yield* Effect.promise((signal) =>
          fetch(url + libraryFileAddress(newest.item, newest.version, newest.lead.path), {
            signal,
          }).then((response) => response.text()),
        );

        assert.contains(file, "24 hours");
        assert.equal((yield* visitor("LibraryTrash", {})).length, 1);
      }),
    ),
  );

  test(
    "a visitor stays signed in to the demo and to a real hub on the same hostname",
    demoTest(() =>
      Effect.gen(function* () {
        const { url, visitor } = yield* openDashboard;

        const post = (path: string, body?: unknown) =>
          Effect.promise((signal) =>
            fetch(url + path, {
              method: "POST",
              headers: {
                cookie: "fleetfrog_session=from-a-real-hub",
                ...(body !== undefined && { "content-type": "application/json" }),
              },
              ...(body !== undefined && { body: JSON.stringify(body) }),
              signal,
            }),
          );

        const signedOut = yield* post("/auth/logout");

        assert.equal(signedOut.status, 204);
        assert.deepEqual(
          signedOut.headers
            .getSetCookie()
            .filter((cookie) => cookie.startsWith("fleetfrog_session=")),
          [],
        );

        const turnedOff = yield* post("/auth/methods", { _tag: "DisablePasswords" });

        assert.equal(turnedOff.status, 409);

        const { projects } = yield* visitor("ReadProjects", {});

        assert.greaterThan(projects.length, 0);
      }),
    ),
  );
});
