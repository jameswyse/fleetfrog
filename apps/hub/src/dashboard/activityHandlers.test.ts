import { randomUUID } from "node:crypto";

import { Array as Arr, DateTime, Effect, Layer, Queue, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { ActivityRpcs, BatchNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  type ActivityPage,
  BatchId,
  everyActivity,
  RunId,
  type RunsSnapshot,
} from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { HubServices } from "../hubServices.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ActivityHandlers } from "./activityHandlers.ts";

import type { ActionOutcome, ActionRequest } from "@fleetfrog/protocol/domain/action";
import type { Role } from "@fleetfrog/protocol/domain/user";

const dashboard = Layer.merge(ActivityHandlers, DashboardAuthenticationLive).pipe(
  Layer.provideMerge(HubServices),
  Layer.provide(testHubConfig({ demo: true })),
);

const signIn = Effect.fnUntraced(function* (role: Role) {
  const users = yield* UserStore;
  const auth = yield* AuthSettingsStore;
  const sessions = yield* DashboardSessions;

  const { id } = yield* users.create({
    email: Email.make(`${role}@example.test`),
    displayName: role,
    role,
    passwordHash: null,
  });

  yield* auth.update((settings) => ({ ...settings, passwords: true }));

  return { headers: { cookie: `fleetfrog_session=${yield* sessions.start(id)}` } };
});

const machineId = MachineId.make(randomUUID());
const now = DateTime.nowUnsafe();
const path = "/work/orchard";
const failed: ActionOutcome = { _tag: "Failed", message: "Refused" };
const target = { _tag: "Checkout" as const, id: TrashId.make(randomUUID()) };

const switchTo = { _tag: "Switch" as const, path, branch: "main", stashChanges: false };

const trash: ActionRequest = { _tag: "Trash", path, fingerprint: "a", removeCaches: false };

const forAdmins: ReadonlyArray<ActionRequest> = [
  trash,
  { _tag: "Restore", target },
  { _tag: "Archive", path },
  { _tag: "Unarchive", path },
];

const record = Effect.fnUntraced(function* (
  minutesAgo: number,
  requests: Arr.NonEmptyReadonlyArray<ActionRequest>,
  outcome: ActionOutcome | null,
) {
  const id = BatchId.make(randomUUID());

  yield* ActivityStore.use((store) =>
    store.createBatch({
      id,
      kind: requests[0]._tag,
      scope: { _tag: "All" },
      requestedAt: DateTime.subtract(now, { minutes: minutesAgo }),
      requestedBy: null,
      runs: Arr.map(requests, (request) => ({
        id: RunId.make(randomUUID()),
        machineId,
        machineName: "Studio",
        repositoryKey: null,
        repositoryName: "orchard",
        path,
        request,
        outcome,
      })),
    }),
  );

  return id;
});

const batchIds = (page: ActivityPage) =>
  page.entries.flatMap((entry) => (entry._tag === "Batch" ? [entry.batch.id] : []));

const shownRuns = ({ activeBatches, active, latest }: RunsSnapshot) => ({
  activeBatches: activeBatches.map(({ id }) => id),
  active: active.map(({ batchId }) => batchId),
  latest: latest.map(({ batchId }) => batchId),
});

test(
  "people see only the runs their role may start, at first and as they change",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ActivityRpcs);
      const user = yield* signIn("user");
      const admin = yield* signIn("admin");

      const fetched = yield* record(90, [{ _tag: "Fetch", path }], failed);
      const switched = yield* record(80, [{ ...switchTo, discardChanges: false }], null);

      const hidden = yield* Effect.forEach(forAdmins, (request) => record(70, [request], failed));
      const purged = yield* record(60, [{ _tag: "Purge", target }], failed);

      const discarded = yield* record(
        50,
        [
          { ...switchTo, discardChanges: false },
          { ...switchTo, discardChanges: true },
        ],
        failed,
      );

      const running = yield* record(1, [{ _tag: "Archive", path }], null);

      const watch = Effect.fnUntraced(function* (viewer: typeof user) {
        const snapshots = yield* Queue.unbounded<RunsSnapshot>();
        const pages = yield* Queue.unbounded<ActivityPage>();

        yield* client.WatchRuns(undefined, viewer).pipe(
          Stream.runForEach((snapshot) => Queue.offer(snapshots, snapshot)),
          Effect.forkScoped,
        );
        yield* client
          .WatchActivity({ filter: { ...everyActivity, kinds: ["Git"] }, limit: 2 }, viewer)
          .pipe(
            Stream.runForEach((page) => Queue.offer(pages, page)),
            Effect.forkScoped,
          );

        return {
          runs: Queue.take(snapshots).pipe(Effect.map(shownRuns)),
          page: Queue.take(pages).pipe(
            Effect.map((page) => ({ batches: batchIds(page), hasMore: page.hasMore })),
          ),
        };
      });

      const userSees = yield* watch(user);
      const adminSees = yield* watch(admin);

      assert.deepEqual(yield* userSees.runs, {
        activeBatches: [switched],
        active: [switched],
        latest: [fetched],
      });
      assert.deepEqual(yield* userSees.page, { batches: [switched, fetched], hasMore: false });

      const { latest, ...unfinished } = yield* adminSees.runs;
      assert.deepEqual(unfinished, {
        activeBatches: [switched, running],
        active: [switched, running],
      });
      assert(latest.includes(purged));
      assert.deepEqual(yield* adminSees.page, { batches: [running, discarded], hasMore: true });

      const stashed = yield* record(0, [{ _tag: "Stash", path }], null);
      const trashed = yield* record(0, [trash], null);
      yield* ActivityFeed.use((feed) => feed.invalidate);

      assert.deepEqual((yield* userSees.runs).active, [switched, stashed]);
      assert.deepEqual((yield* userSees.page).batches, [stashed, switched]);
      assert.deepEqual((yield* adminSees.runs).active, [switched, running, stashed, trashed]);

      const open = (batchId: BatchId, viewer: typeof user) =>
        client.WatchBatch({ batchId }, viewer).pipe(Stream.take(1), Stream.runCollect);

      const missing = BatchId.make(randomUUID());

      for (const batchId of [...hidden, purged, discarded, running, missing]) {
        assert.deepEqual(yield* Effect.flip(open(batchId, user)), new BatchNotFound({ batchId }));
      }

      assert.match(yield* open(fetched, user), [{ batch: { id: fetched } }]);
      assert.match(yield* open(purged, admin), [{ batch: { id: purged } }]);
    }).pipe(Effect.scoped, Effect.provide(dashboard)),
  ),
);
