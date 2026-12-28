import { randomUUID } from "node:crypto";

import { NodeFileSystem } from "@effect/platform-node";
import { DateTime, Effect, Fiber, FileSystem, Layer, Option, Schedule, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AgentAuthenticationLive } from "../agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "../agents/agentHandlers.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardHandlers } from "../dashboard/dashboardHandlers.ts";
import { demoMachines, demoRepositories } from "../demo/demoFleetData.ts";
import { machineInfo, buildWorld, renderCheckouts } from "../demo/demoWorld.ts";
import { HubServices, StoredServices } from "../hubServices.ts";
import { PairingHandlers } from "../pairing/pairingHandlers.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ActionDispatcher } from "./actionDispatcher.ts";

const services = Layer.mergeAll(
  PairingHandlers,
  AgentHandlers,
  AgentAuthenticationLive,
  DashboardHandlers,
  DashboardAuthenticationLive,
).pipe(
  Layer.provideMerge(HubServices),
  Layer.provideMerge(testHubConfig({ demo: true, authModeOverride: "none" })),
);

test(
  "a run that a hub restart cut off ends as interrupted",
  liveEffect(() =>
    Effect.gen(function* () {
      const dataDirectory = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped());
      const database = Layer.succeedContext(yield* Layer.build(TestDatabase));

      const store = yield* ActivityStore.pipe(
        Effect.provide(ActivityStore.layer.pipe(Layer.provide(database))),
      );

      const batchId = BatchId.make(randomUUID());

      yield* store.createBatch({
        id: batchId,
        kind: "Fetch",
        scope: { _tag: "All" },
        requestedAt: yield* DateTime.now,
        requestedBy: null,
        runs: [
          {
            id: RunId.make(randomUUID()),
            machineId: MachineId.make(randomUUID()),
            machineName: "Studio",
            repositoryKey: null,
            repositoryName: "orchard",
            path: "/orchard",
            request: { _tag: "Fetch", path: "/orchard" },
            outcome: null,
          },
        ],
      });

      yield* Layer.build(StoredServices).pipe(
        Effect.provide(
          configuredStore.pipe(
            Layer.provideMerge(Layer.merge(database, testHubConfig({ dataDirectory }))),
          ),
        ),
      );

      assert.match((yield* store.batch(batchId, { role: "admin" })).runs, [
        { run: { state: { _tag: "Finished", outcome: { _tag: "Interrupted" } } } },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  ),
);

const connected = Effect.gen(function* () {
  const dashboard = yield* RpcTest.makeClient(DashboardRpcs);
  const agent = yield* RpcTest.makeClient(AgentRpcs);
  const pairing = yield* RpcTest.makeClient(PairingRpcs);
  const now = yield* DateTime.now;

  const [machine] = buildWorld({
    machines: demoMachines,
    repositories: demoRepositories,
    now,
  }).machines;

  assert(machine);
  const [checkout] = renderCheckouts(machine, now);
  assert(checkout);

  const { code } = yield* dashboard.CreatePairingOffer({
    purpose: null,
    features: { repositories: true, sessions: true },
  });

  const { machineId, token } = yield* pairing.Pair({
    code,
    info: machineInfo(machine.spec, now, "1.0.0"),
    suggestedRoots: [],
  });

  const headers = { headers: { authorization: "Bearer " + token } };
  const sessions = yield* AgentSessions;

  const commands = yield* sessions.connect({
    machineId,
    capabilities: {
      allowedTiers: ["git", "cleanup"],
      policyReadable: true,
      updatesItself: false,
      checksGitState: true,
      checksDiscard: true,
      checksCleanup: true,
      clearsRebuildable: true,
    },
  });

  const path = "/repo";
  yield* agent.Report(
    {
      report: {
        _tag: "Discovery",
        roots: [],
        completedAt: now,
        checkouts: [
          { ...checkout, path },
          { ...checkout, path: "/new" },
        ],
      },
    },
    headers,
  );

  return {
    dashboard,
    agent,
    sessions,
    headers,
    machineId,
    path,
    key: repositoryKey(checkout.identity),
    commands,
  };
});

for (const complete of [true, false]) {
  test(
    complete
      ? "the agent checks the files the dashboard confirmed, even if the latest scan differs"
      : "a dashboard discard with a capped list still checks the repo, branch and commit",
    liveEffect(() =>
      Effect.gen(function* () {
        const { dashboard, machineId, path, key, commands } = yield* connected;

        const guard = {
          repositoryKey: key,
          branch: "before",
          commit: "abc",
          ...(complete && { changes: { changed: [], untracked: ["notes"] } }),
        };

        yield* dashboard.StartBatch({
          request: {
            _tag: "Targeted",
            runs: [{ machineId, request: { _tag: "Discard", path }, guard }],
          },
        });

        const command = yield* commands.pipe(
          Stream.filter((c) => c._tag === "RunAction"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        assert.deepEqual(command.guard, guard);
      }).pipe(Effect.scoped, Effect.provide(services)),
    ),
  );
}

test(
  "Pull runs only on the machine, repository and path confirmed before the scan",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, path, key, commands } = yield* connected;

      const batch = yield* dashboard.StartBatch({
        request: {
          _tag: "Pull",
          scope: { _tag: "All" },
          targets: [{ machineId, path, repositoryKey: key }],
        },
      });

      const detail = yield* dashboard
        .WatchBatch(batch)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(
        detail.runs.map(({ run }) => run.path),
        [path],
      );

      const command = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(command.request, { _tag: "Pull", path, repositoryKey: key });
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "a vanished target gets a result and the agent can confirm a removal after reconnecting",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, path, agent, sessions, headers, commands } = yield* connected;

      const request = {
        _tag: "RemoveWorktree",
        path,
        worktree: "/linked",
        fingerprint: "checked",
        discardChanges: false,
        deleteBranch: { name: "topic", sha: "abc" },
      } as const;

      const batch = yield* dashboard.StartBatch({
        request: {
          _tag: "Targeted",
          runs: [
            { machineId, request },
            { machineId, request: { ...request, path: "/gone", worktree: "/gone-linked" } },
            {
              machineId: MachineId.make("aaaaaaaa-0000-4000-8000-000000000078"),
              request: { ...request, worktree: "/unpaired" },
            },
          ],
        },
      });

      const command = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(command.request, request);
      const { runId } = command;
      yield* agent.ReportAction({ runId, update: { _tag: "Started" } }, headers);
      yield* sessions.disconnect(machineId);

      const interrupted = yield* dashboard.WatchBatch(batch).pipe(
        Stream.filter((detail) => detail.batch.finishedAt !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(interrupted.batch.counts.Interrupted, 1);
      assert.equal(interrupted.runs.length, 3);
      assert.equal(interrupted.batch.counts.Failed, 1);
      assert.deepEqual(interrupted.runs.map(({ run }) => run.path).toSorted(), [
        "/gone-linked",
        "/linked",
        "/unpaired",
      ]);
      assert.equal(interrupted.batch.counts.Skipped, 1);

      const result = {
        _tag: "WorktreeRemoved",
        branchDeleted: true,
        stashedFiles: 0,
        discardedFiles: 0,
        savedCommits: 0,
        deletedIgnored: 0,
      } as const;

      yield* agent.ReportAction(
        { runId, update: { _tag: "Finished", outcome: { _tag: "Succeeded", result }, output: [] } },
        headers,
      );
      yield* agent.ReportAction(
        { runId, update: { _tag: "Finished", outcome: { _tag: "Cancelled" }, output: [] } },
        headers,
      );

      const final = yield* dashboard
        .WatchBatch(batch)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      const completed = final.runs.find(({ run }) => run.id === runId)?.run.state;
      assert(completed?._tag === "Finished");
      assert.equal(
        final.batch.finishedAt?.epochMilliseconds,
        completed.finishedAt.epochMilliseconds,
      );
      assert.equal(final.batch.counts.Interrupted, 0);
      assert.equal(final.batch.counts.Succeeded, 1);
      assert.match(final.runs.find(({ run }) => run.id === runId)?.run.state, {
        _tag: "Finished",
        outcome: { _tag: "Succeeded", result },
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "running actions keep updating while reports arrive without a pause",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard } = yield* connected;
      const activity = yield* ActivityFeed;

      yield* activity.invalidate.pipe(
        Effect.repeat(Schedule.spaced("25 millis")),
        Effect.forkScoped,
      );

      const updates = yield* dashboard
        .WatchRuns()
        .pipe(Stream.take(3), Stream.runCount, Effect.timeout("5 seconds"));

      assert.equal(updates, 3);
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "a run lost while the database refuses writes ends as interrupted once it accepts them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, sessions, machineId, path, key } = yield* connected;
      const sql = yield* SqlClient.SqlClient;

      const batch = yield* dashboard.StartBatch({
        request: {
          _tag: "Pull",
          scope: { _tag: "All" },
          targets: [{ machineId, path, repositoryKey: key }],
        },
      });

      yield* sql`create sequence refusals`;
      yield* sql`create function refuse_write() returns trigger language plpgsql as
        'begin perform nextval(''refusals''); raise exception ''disk full'' using errcode = ''53100''; end'`;
      yield* sql`create trigger refuse_write before update on action_runs
        for each statement execute function refuse_write()`;

      yield* sessions.disconnect(machineId);
      yield* sql`select 1 from refusals where is_called`.pipe(
        Effect.repeat({
          until: (refused) => refused.length > 0,
          schedule: Schedule.spaced("10 millis"),
        }),
      );
      yield* sql`drop trigger refuse_write on action_runs`;

      const ended = yield* dashboard.WatchBatch(batch).pipe(
        Stream.filter((detail) => detail.batch.finishedAt !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.timeout("10 seconds"),
      );

      assert.equal(ended.batch.counts.Interrupted, 1);
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "inspection returns the worktree commit the agent saw before removal",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, path, agent, commands, headers } = yield* connected;
      const worktree = "/topic";

      const inspecting = yield* dashboard
        .InspectCheckout({ machineId, path, worktree })
        .pipe(Effect.forkScoped);

      const command = yield* commands.pipe(
        Stream.filter((c) => c._tag === "Inspect"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(command.worktree, worktree);

      const inspection = {
        path: worktree,
        branch: "topic",
        sha: "new",
        fingerprint: "fingerprint",
        missing: null,
        locked: null,
        changedFiles: 0,
        untrackedFiles: 0,
        unreachableCommits: 0,
        nestedRepository: null,
        caches: [],
        ignored: { items: [], total: 0 },
      };

      yield* agent.ReportInspection(
        { requestId: command.requestId, result: { _tag: "WorktreeInspected", inspection } },
        headers,
      );
      assert.deepEqual(yield* Fiber.join(inspecting), { _tag: "WorktreeInspected", inspection });
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "cancelling before dispatch settles the batch without sending a command",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, path, commands, sessions } = yield* connected;
      const dispatcher = yield* ActionDispatcher;
      const sql = yield* SqlClient.SqlClient;

      const batchId = yield* sql.withTransaction(
        Effect.gen(function* () {
          const id = yield* dispatcher.start(
            { _tag: "Fetch", scope: { _tag: "Checkout", machineId, path } },
            null,
          );

          yield* dispatcher.cancel({ _tag: "Batch", batchId: id }, "admin");

          return id;
        }),
      );

      const detail = yield* dashboard
        .WatchBatch({ batchId })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(detail.batch.counts.Cancelled, 1);
      yield* sessions.refresh([machineId]);

      const first = yield* commands.pipe(
        Stream.filter(
          (c) => c._tag === "RunAction" || c._tag === "CancelAction" || c._tag === "Refresh",
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(first._tag, "Refresh");
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "Clean up sends the reviewed targets once and keeps partial results after a disconnect",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, path, key, commands, sessions, agent, headers } =
        yield* connected;

      const batchId = BatchId.make(randomUUID());
      const target = { repositoryKey: key, folderId: "first", branch: "main", commit: "abc" };

      const request = {
        _tag: "CleanUp",
        batchId,
        runs: [
          {
            machineId,
            target,
            request: {
              _tag: "ClearRebuildable",
              path,
              folders: [{ path: "dist", stamp: "before" }],
            },
          },
          {
            machineId,
            target,
            request: {
              _tag: "Trash",
              path: "/gone",
              fingerprint: "inspected",
              removeCaches: false,
            },
          },
        ],
      } as const;

      yield* dashboard.StartBatch({ request });
      yield* dashboard.StartBatch({ request });
      yield* sessions.disconnect(machineId);

      const sent = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunCleanup" || command._tag === "RunAction"),
        Stream.runCollect,
      );

      assert.equal(sent.length, 1);
      const command = sent[0];
      assert(command?._tag === "RunCleanup");
      assert.deepEqual(command.target, target);
      assert.deepEqual(command.request, request.runs[0].request);
      yield* agent.ReportAction(
        {
          runId: command.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Succeeded", result: { _tag: "RebuildableCleared" } },
            output: [],
          },
        },
        headers,
      );

      const detail = yield* dashboard.WatchBatch({ batchId }).pipe(
        Stream.filter(({ batch }) => batch.finishedAt !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(detail.batch.kind, "CleanUp");
      assert.equal(detail.batch.counts.Succeeded, 1);
      assert.equal(detail.batch.counts.Skipped, 1);
      assert.match(detail.runs.find(({ run }) => run.path === "/gone")?.run.state, {
        _tag: "Finished",
        outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);
