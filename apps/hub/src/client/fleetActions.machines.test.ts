import { randomUUID } from "node:crypto";

import { DateTime, Effect, Fiber, Schema, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hubVersion } from "../hubBuild.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import {
  adminClient,
  checkoutPath,
  fleetClient,
  orchard,
  startInspection,
} from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

import type { InspectionResult } from "@fleetfrog/protocol/domain/trash";

const checked: InspectionResult = {
  _tag: "Inspected",
  inspection: {
    fingerprint: "seen",
    sizeBytes: 9000,
    remote: { _tag: "Fetched" },
    unpushedBranches: Array.from({ length: 120 }, (_, index) => ({
      name: `idea-${index}`,
      commits: 1,
    })),
    unpushedCommits: 120,
    unpushedTags: 0,
    operation: null,
    submodules: 0,
    stashes: 2,
    changedFiles: 1,
    untrackedFiles: 0,
    ignored: { items: [{ path: ".env", sizeBytes: 10 }], total: 1 },
    caches: [{ path: "node_modules", sizeBytes: 4000 }],
    linkedWorktrees: 0,
    brokenWorktrees: 0,
    deletionProblem: null,
  },
};

test(
  "a client whose person isn't an admin can't see or run admin actions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, machineId } = yield* fleetClient;
      const { areas } = yield* grant.client("Actions", {});

      for (const area of [
        "inspect",
        "inspection",
        "inspection-files",
        "disk-use",
        "disk-use-copies",
        "clear-build-files",
        "update-agent",
        "folders",
        "archive",
        "unarchive",
        "delete-branches",
        "drop-stashes",
        "remove-worktree",
        "trash",
        "restore",
        "forget",
      ]) {
        assert(!areas.includes(area));
        assert.equal(
          (yield* Effect.flip(grant.client("Actions", { area, target: machineId })))._tag,
          "Denied",
        );
      }

      for (const [action, input] of [
        ["Inspect", { target: orchard, machineId, path: checkoutPath }],
        ["MeasureDiskUse", { machineId, change: "Start" }],
        ["UpdateAgent", { target: "all" }],
        ["ChangeFolder", { machineId, change: "Add", path: "~/Orchard" }],
        ["Archive", { target: "all", copies: [{ machineId, path: checkoutPath }] }],
        ["Unarchive", { target: "all", copies: [{ machineId, path: checkoutPath }] }],
        ["Trash", { inspectionId: randomUUID() }],
        ["ClearRebuildable", { machineId, paths: [checkoutPath] }],
        ["RemoveWorktree", { inspectionId: randomUUID() }],
        [
          "DeleteBranches",
          { target: "all", branches: [{ machineId, path: checkoutPath, name: "main", sha: "a1" }] },
        ],
        ["DropStashes", { target: "all", stashes: [{ machineId, path: checkoutPath, sha: "b2" }] }],
        [
          "Restore",
          {
            target: "all",
            items: [{ machineId, item: { _tag: "Checkout", id: randomUUID() } }],
          },
        ],
        ["ForgetCopy", { machineId, path: checkoutPath }],
      ] as const) {
        assert.equal(
          (yield* Effect.flip(grant.client("Act", { action, input, revision: "any" })))._tag,
          "Denied",
        );
      }
    }),
  ),
);

test(
  "an inspection gives counts, then names, to the client that asked",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* adminClient({ allowedTiers: ["cleanup"] });
      const { hub, owner, list, next } = client;
      const id = yield* startInspection(client);
      const { requestId, ...request } = yield* next("Inspect");
      assert.deepEqual(request, { _tag: "Inspect", path: checkoutPath, worktree: null });
      yield* hub.agent.ReportInspection({ requestId, result: checked }, hub.asMachine);

      const { current } = yield* list("inspection", id);
      assert.match(current, {
        state: "Checked",
        path: checkoutPath,
        nothingUnique: false,
        unpushedBranches: 120,
        stashes: 2,
        ignored: 1,
        caches: { total: 1, bytes: 4000 },
      });
      assert.notContains(JSON.stringify(current), ".env");

      const names = yield* list("inspection-files", id);
      assert.match(names.current, { ignored: { total: 1, items: [{ path: ".env" }] } });
      assert.contains(JSON.stringify(names.current), "idea-119");

      const other = yield* hub.grant(owner, "read");
      yield* hub.rpc(owner, {
        _tag: "Update",
        id: other.id,
        revision: 1,
        label: "Shed",
        historyRead: false,
        projects: "all",
        fleetActions: true,
      });
      assert.deepEqual(
        yield* Effect.flip(other.client("Actions", { area: "inspection", target: id })),
        yield* Effect.flip(list("inspection", "never-issued")),
      );
    }),
  ),
);

test(
  "an inspection that's still running is kept when later ones finish, and answers as checking",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* adminClient({ allowedTiers: ["cleanup"] });
      const { hub, grant, list, next } = client;
      const slow = yield* startInspection(client);
      yield* next("Inspect");

      for (let finished = 0; finished < 20; finished++) {
        const id = yield* startInspection(client);
        const { requestId } = yield* next("Inspect");
        yield* hub.agent.ReportInspection({ requestId, result: checked }, hub.asMachine);
        assert.match((yield* list("inspection", id)).current, { state: "Checked" });
      }

      const { call } = yield* connect(grant.env);
      assert.match(reply(yield* call("actions-list", { area: "inspection", target: slow })), {
        current: { state: "Checking" },
      });
    }),
  ),
);

test(
  "one client can't have more than four inspections running",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* adminClient({ allowedTiers: ["cleanup"] });

      for (let started = 0; started < 4; started++) {
        yield* startInspection(client);
      }

      assert.match(yield* Effect.flip(startInspection(client)), {
        _tag: "InvalidAction",
        unavailable: true,
      });
    }),
  ),
);

test(
  "a machine that doesn't allow cleanup isn't asked to inspect",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* adminClient();
      assert.match((yield* client.list("inspect", orchard)).current, [
        { path: checkoutPath, blocked: Schema.is(Schema.String) },
      ]);
      assert.match(yield* Effect.flip(startInspection(client)), {
        _tag: "InvalidAction",
        unavailable: true,
      });
    }),
  ),
);

test(
  "measuring disk use starts and stops only from the state the client reviewed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, act, list, review, next } = yield* adminClient({
        measuresDiskUse: true,
      });

      const start = { machineId, change: "Start" };
      const stop = { machineId, change: "Stop" };
      const idle = yield* review("disk-use", machineId);
      assert.match(yield* Effect.flip(act("MeasureDiskUse", stop, idle)), { unavailable: true });
      yield* act("MeasureDiskUse", start, idle);
      const { requestId } = yield* next("MeasureDiskUse");
      assert.equal((yield* Effect.flip(act("MeasureDiskUse", start, idle)))._tag, "ActionChanged");
      const measuring = yield* review("disk-use", machineId);
      assert.match(yield* Effect.flip(act("MeasureDiskUse", start, measuring)), {
        unavailable: true,
      });

      const use = {
        measuredAt: yield* DateTime.now,
        disk: {
          name: "Orchard",
          holdsHome: true,
          totalBytes: 1000,
          freeBytes: 400,
          purgeableBytes: 0,
        },
        sharesBlocks: false,
        groups: [{ kind: "repositories" as const, bytes: 250, incomplete: false, parts: [] }],
        checkouts: [
          {
            path: checkoutPath,
            bytes: 250,
            rebuildableBytes: 50,
            privateBytes: 200,
            privateRebuildableBytes: 0,
            changedAt: null,
            incomplete: false,
          },
        ],
        largeItems: {
          finished: true,
          items: [
            {
              path: "/orchard/old/target",
              kind: "rebuildable" as const,
              bytes: 90,
              incomplete: false,
            },
          ],
        },
        localSnapshots: 3,
      };

      yield* hub.agent.ReportDiskUse(
        { requestId, result: { _tag: "Measured", use } },
        hub.asMachine,
      );

      assert.match((yield* list("disk-use", machineId)).current, {
        measurement: { state: "Idle" },
        latest: {
          disk: { usedBytes: 600 },
          groups: [{ kind: "repositories", bytes: 250 }],
          everythingElseBytes: 350,
          otherLargeItems: [{ path: "/orchard/old/target", kind: "rebuildable", bytes: 90 }],
          localSnapshots: 3,
          copies: { total: 1, bytes: 250 },
        },
      });
      assert.match((yield* list("disk-use-copies", machineId)).current, {
        total: 1,
        copies: [
          {
            path: checkoutPath,
            repositoryKey: orchard,
            bytes: 250,
            privateBytes: 200,
            privateRebuildableBytes: 0,
          },
        ],
      });

      const scan = yield* act(
        "MeasureDiskUse",
        { machineId, change: "Copies" },
        yield* review("disk-use", machineId),
      );

      assert.match(scan.result, { state: "MeasuringCopies" });
      assert.match((yield* list("disk-use-copies", machineId)).current, { state: "Measuring" });

      const command = yield* next("MeasureDiskUse");
      assert(command.repositoriesOnly);
      yield* hub.agent.ReportDiskUse(
        {
          requestId: command.requestId,
          result: {
            _tag: "Measured",
            use: { ...use, checkouts: use.checkouts.map((copy) => ({ ...copy, bytes: 300 })) },
          },
        },
        hub.asMachine,
      );
      assert.match((yield* list("disk-use-copies", machineId)).current, {
        copies: [{ path: checkoutPath, repositoryKey: orchard, bytes: 300 }],
      });
      assert.match((yield* list("disk-use", machineId)).current, {
        latest: { largestCopies: [{ bytes: 250 }] },
      });

      yield* act(
        "MeasureDiskUse",
        { machineId, change: "Copies" },
        yield* review("disk-use", machineId),
      );
      const failed = yield* next("MeasureDiskUse");
      yield* hub.agent.ReportDiskUse(
        { requestId: failed.requestId, result: { _tag: "Failed", message: "Disconnected" } },
        hub.asMachine,
      );
      assert.match((yield* list("disk-use-copies", machineId)).current, { state: "Failed" });
      yield* hub.dashboard.MeasureDiskUse({ machineId }, { headers: { cookie: owner } });
      const retry = yield* next("MeasureDiskUse");
      yield* hub.agent.ReportDiskUse(
        {
          requestId: retry.requestId,
          result: {
            _tag: "Measured",
            use: { ...use, measuredAt: DateTime.add(use.measuredAt, { seconds: 1 }) },
          },
        },
        hub.asMachine,
      );
      assert.match((yield* list("disk-use-copies", machineId)).current, {
        copies: [{ bytes: 250 }],
      });

      yield* act("MeasureDiskUse", start, yield* review("disk-use", machineId));
      yield* act("MeasureDiskUse", stop, yield* review("disk-use", machineId));
      yield* next("StopMeasuringDiskUse");
      assert.match((yield* list("disk-use", machineId)).current, {
        measurement: { state: "Idle" },
        latest: { copies: { total: 1 } },
      });
    }),
  ),
);

test(
  "disk-use distinguishes an offline retry from an active measurement and accepts Stop",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, list, review, next } = yield* adminClient({
        measuresDiskUse: true,
      });

      yield* act(
        "MeasureDiskUse",
        { machineId, change: "Start" },
        yield* review("disk-use", machineId),
      );
      yield* next("MeasureDiskUse");
      yield* hub.agents.disconnect(machineId);
      yield* hub.feed.invalidate;
      assert.match((yield* list("disk-use", machineId)).current, {
        measurement: { state: "WaitingForReconnect" },
        blocked: "Measurement will restart when the machine reconnects. Use change=Stop to cancel.",
      });

      yield* act(
        "MeasureDiskUse",
        { machineId, change: "Stop" },
        yield* review("disk-use", machineId),
      );
      assert.match((yield* list("disk-use", machineId)).current, {
        measurement: { state: "Idle" },
      });
    }),
  ),
);

const updatable = { updatesItself: true, allowedTiers: ["git", "update"] } as const;

test(
  "a pending release blocks the dashboard, paired CLI and client actions until the files arrive",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, list, act, review, next } = yield* adminClient(updatable);
      const revision = yield* review("update-agent", "all");
      yield* SubscriptionRef.set(hub.updates.release, new Set());
      yield* hub.feed.invalidate;

      assert.match((yield* list("update-agent", "all")).current, { machines: [] });
      assert.match((yield* list("update-agent", machineId)).current, {
        machines: [{ machineId, update: { state: "OutOfDate" }, blocked: /isn't available yet/ }],
      });
      yield* Effect.flip(act("UpdateAgent", { target: "all" }, revision));
      assert.match(
        yield* Effect.flip(
          hub.dashboard.UpdateAgent({ machineId }, { headers: { cookie: owner } }),
        ),
        { _tag: "AgentNotUpdatable", pendingRelease: hubVersion },
      );
      assert.match(yield* Effect.flip(hub.agent.TargetVersion(undefined, hub.asMachine)), {
        _tag: "AgentReleasePending",
      });
      assert.equal((yield* hub.machines.find(machineId)).update, null);

      yield* SubscriptionRef.set(hub.updates.release, "checking");

      const recovery = yield* hub.agent
        .TargetVersion(undefined, hub.asMachine)
        .pipe(Effect.forkChild({ startImmediately: true }));

      yield* SubscriptionRef.set(hub.updates.release, null);
      assert.deepEqual(yield* Fiber.join(recovery), {
        version: hubVersion,
      });
      yield* SubscriptionRef.set(hub.updates.release, "unknown");
      yield* hub.dashboard.UpdateAgent({ machineId }, { headers: { cookie: owner } });
      assert.deepEqual(yield* next("Update"), { _tag: "Update", version: hubVersion });
    }),
  ),
);

test(
  "updating every agent names the machine that restarts and credits the client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, act, review, next, list } = yield* adminClient(updatable);
      const revision = yield* review("update-agent", "all");
      assert.match((yield* act("UpdateAgent", { target: "all" }, revision)).result, {
        version: hubVersion,
        restarting: [{ machineId }],
        skipped: [],
      });
      assert.deepEqual(yield* next("Update"), { _tag: "Update", version: hubVersion });
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "AgentUpdateStarted", machineId },
        by: { viaClient: true },
      });
      assert.match((yield* list("update-agent", machineId)).current, {
        machines: [{ machineId, update: { state: "Updating" } }],
      });
    }),
  ),
);

test(
  "an agent with a repo action queued isn't restarted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, act, review, fetch, list } = yield* adminClient(updatable);
      const revision = yield* review("update-agent", machineId);
      yield* fetch(yield* review("fetch", "all"));
      const failure = yield* Effect.flip(act("UpdateAgent", { target: machineId }, revision));
      assert(failure._tag === "InvalidAction" && failure.unavailable);
      assert.contains(failure.reason, "restarting the agent would stop them");
      assert.match((yield* list("update-agent", machineId)).current, {
        machines: [{ runsInProgress: 1, update: { state: "OutOfDate" } }],
      });
    }),
  ),
);

test(
  "a machine reviewed as blocked isn't restarted once the blocker clears",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, fetch, next } = yield* adminClient(updatable);
      yield* fetch(yield* review("fetch", "all"));
      const { runId } = yield* next("RunAction");
      const revision = yield* review("update-agent", "all");
      yield* hub.agent.ReportAction(
        { runId, update: { _tag: "Finished", outcome: { _tag: "Cancelled" }, output: [] } },
        hub.asMachine,
      );
      const failure = yield* Effect.flip(act("UpdateAgent", { target: "all" }, revision));
      assert(failure._tag === "InvalidAction" || failure._tag === "ActionChanged");
      assert.match(
        (yield* act("UpdateAgent", { target: "all" }, yield* review("update-agent", "all"))).result,
        { restarting: [{ machineId }] },
      );
    }),
  ),
);

test(
  "an update that restarts nothing says why for each machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review } = yield* adminClient({ updatesItself: true });
      const { tokenHash } = issueAgentToken();
      const offlineId = MachineId.make(randomUUID());
      yield* hub.machines.create({
        ...(yield* hub.machines.find(machineId)),
        id: offlineId,
        owner: null,
        tokenHash,
        pairedAt: hub.now,
      });
      yield* hub.feed.invalidate;

      const failure = yield* Effect.flip(
        act("UpdateAgent", { target: "all" }, yield* review("update-agent", "all")),
      );

      assert(failure._tag === "InvalidAction");

      const [refused, offline] = [machineId, offlineId].map((id) =>
        failure.reason.split("\n").find((line) => line.includes(id)),
      );

      assert.contains(refused ?? "", "hasn't allowed updates");
      assert.contains(offline ?? "", "offline");
    }),
  ),
);

test(
  "updating all leaves out an agent whose last update failed until it's named",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review } = yield* adminClient(updatable);
      yield* hub.agent.ReportUpdateFailure(
        { version: hubVersion, message: "The disk is full." },
        hub.asMachine,
      );
      yield* hub.feed.invalidate;
      const revision = yield* review("update-agent", "all");
      const skipped = yield* Effect.flip(act("UpdateAgent", { target: "all" }, revision));
      assert(skipped._tag === "InvalidAction");
      assert.contains(skipped.reason, "last update failed");
      assert.match(
        (yield* act("UpdateAgent", { target: "all", machineIds: [machineId] }, revision)).result,
        { restarting: [{ machineId }] },
      );
    }),
  ),
);

test(
  "a machine that doesn't allow updates from the hub is refused with the reason",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, act, review } = yield* adminClient({ updatesItself: true });
      const revision = yield* review("update-agent", machineId);
      const failure = yield* Effect.flip(act("UpdateAgent", { target: machineId }, revision));
      assert(failure._tag === "InvalidAction");
      assert.contains(failure.reason, "hasn't allowed updates");
    }),
  ),
);

test(
  "a repo action queued while the second agent waits for its lock stops that restart",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, owner } = yield* adminClient(updatable);
      const first = MachineId.make(randomUUID());
      yield* hub.machines.create({
        ...(yield* hub.machines.find(machineId)),
        id: first,
        owner: null,
        tokenHash: issueAgentToken().tokenHash,
        pairedAt: hub.now,
      });
      yield* hub.agents
        .connect({
          machineId: first,
          capabilities: { ...updatable, reportsLiveUsage: true, policyReadable: true },
        })
        .pipe(Effect.asVoid);
      yield* hub.feed.invalidate;
      const revision = yield* review("update-agent", "all");

      const [, updated] = yield* overlapWrites(
        hub.sql`select id from machines where id = ${machineId} for update`,
        act("UpdateAgent", { target: "all", machineIds: [first, machineId] }, revision),
        hub.dashboard
          .StartBatch(
            { request: { _tag: "Fetch", scope: { _tag: "All" } } },
            { headers: { cookie: owner } },
          )
          .pipe(Effect.orDie),
      ).pipe(Effect.provide(hub.database));

      assert.match(updated.result, {
        restarting: [{ machineId: first }],
        skipped: [{ machineId }],
      });
      assert.equal((yield* hub.machines.find(machineId)).update, null);

      const blocked = yield* Effect.flip(
        hub.dashboard.UpdateAgent({ machineId }, { headers: { cookie: owner } }),
      );

      assert.match(blocked, { _tag: "AgentNotUpdatable", busy: true });
      assert.equal((yield* hub.machines.find(machineId)).update, null);
    }),
  ),
);

test(
  "removing a repo folder needs another look when a scan finds a new copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, setRoots } = yield* adminClient();
      yield* setRoots(["/private-path", "~/Projects"]);
      const remove = { machineId, change: "Remove", path: "/private-path" };
      const revision = yield* review("folders", machineId);
      const [checkout] = (yield* hub.checkouts.onMachine(machineId)).values();
      assert(checkout);
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...checkout, path: "/private-path/another" }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;
      assert.equal(
        (yield* Effect.flip(act("ChangeFolder", remove, revision)))._tag,
        "ActionChanged",
      );
      assert.deepEqual((yield* hub.machines.find(machineId)).discoveryRoots, [
        "/private-path",
        "~/Projects",
      ]);
    }),
  ),
);

test(
  "removing a folder says which copies stop being tracked and deletes nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, machineId, act, review, list, setRoots } = yield* adminClient();
      yield* setRoots(["/private-path", "~/Projects"]);
      const remove = { machineId, change: "Remove", path: "/private-path" };
      const revision = yield* review("folders", machineId);
      assert.match((yield* list("folders", machineId)).current, {
        folders: [
          { path: "/private-path", default: true, copiesOnlyHere: 1 },
          { path: "~/Projects", default: false, copiesOnlyHere: 0 },
        ],
      });
      assert.match((yield* act("ChangeFolder", remove, revision)).result, {
        filesDeleted: 0,
        stopsTracking: { total: 1, copies: [{ repositoryKey: orchard, path: checkoutPath }] },
      });
      assert.deepEqual((yield* hub.machines.find(machineId)).discoveryRoots, ["~/Projects"]);
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "DiscoveryRootsChanged", roots: ["~/Projects"] },
        by: { viaClient: true },
      });
      assert.equal(
        (yield* Effect.flip(act("ChangeFolder", remove, revision)))._tag,
        "ActionChanged",
      );
      assert.equal(
        (yield* Effect.flip(act("ChangeFolder", remove, yield* review("folders", machineId))))._tag,
        "InvalidAction",
      );
    }),
  ),
);

test(
  "a copy under another folder stays tracked when its parent folder is removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, list, setRoots } = yield* adminClient();
      yield* setRoots(["/private-path", "/private-path/backend"]);
      assert.match((yield* list("folders", machineId)).current, {
        folders: [{ copiesOnlyHere: 0 }, { copiesOnlyHere: 0 }],
      });
    }),
  ),
);

test(
  "adding a listed folder that's missing tries to create it again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, next, setRoots } = yield* adminClient();
      yield* setRoots(["~/Orchard"]);
      yield* hub.agent.Report(
        {
          report: {
            _tag: "Discovery",
            checkouts: [],
            roots: [{ path: "~/Orchard", status: "Missing" }],
            completedAt: hub.now,
          },
        },
        hub.asMachine,
      );
      yield* hub.feed.invalidate;

      const adding = yield* act(
        "ChangeFolder",
        { machineId, change: "Add", path: "~/Orchard" },
        yield* review("folders", machineId),
      ).pipe(Effect.forkScoped);

      const { requestId } = yield* next("CreateFolder");
      yield* hub.agent.ReportFolder({ requestId, outcome: { _tag: "Created" } }, hub.asMachine);
      assert.match((yield* Fiber.join(adding)).result, { folder: { _tag: "Created" } });
      assert.deepEqual((yield* hub.machines.find(machineId)).discoveryRoots, ["~/Orchard"]);
    }),
  ),
);

test(
  "creating a configured folder never changes which folders are scanned",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, next } = yield* adminClient();
      yield* hub.machines.setArchiveFolder({ machineId, folder: "~/Archive" });
      yield* hub.feed.invalidate;
      const revision = yield* review("folders", machineId);

      const create = (path: string) =>
        act("ChangeFolder", { machineId, change: "Create", path }, revision);

      assert.equal((yield* Effect.flip(create("~/Other")))._tag, "InvalidAction");
      const creating = yield* create("~/Archive").pipe(Effect.forkScoped);
      const { requestId, path } = yield* next("CreateFolder");
      assert.equal(path, "~/Archive");
      yield* hub.agent.ReportFolder({ requestId, outcome: { _tag: "Created" } }, hub.asMachine);
      assert.match((yield* Fiber.join(creating)).result, { folder: { _tag: "Created" } });
      assert.deepEqual((yield* hub.machines.find(machineId)).discoveryRoots, []);
    }),
  ),
);

test(
  "adding a folder creates it on a machine that allows it, and refuses an unusable path",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, act, review, next } = yield* adminClient();
      yield* hub.machines.setArchiveFolder({ machineId, folder: "~/Archive" });
      const revision = yield* review("folders", machineId);

      for (const path of [
        "orchard",
        "   ",
        "/orchard\0",
        "~/Archive/2025",
        "~/Archive/",
        "~/Archive/../Projects",
      ]) {
        assert.equal(
          (yield* Effect.flip(act("ChangeFolder", { machineId, change: "Add", path }, revision)))
            ._tag,
          "InvalidAction",
        );
      }

      const adding = yield* act(
        "ChangeFolder",
        { machineId, change: "Add", path: " ~/Orchard " },
        revision,
      ).pipe(Effect.forkScoped);

      const { requestId, path } = yield* next("CreateFolder");
      assert.equal(path, "~/Orchard");
      yield* hub.agent.ReportFolder({ requestId, outcome: { _tag: "Created" } }, hub.asMachine);
      assert.match((yield* Fiber.join(adding)).result, { folder: { _tag: "Created" } });
      assert.deepEqual((yield* hub.machines.find(machineId)).discoveryRoots, ["~/Orchard"]);
    }),
  ),
);
