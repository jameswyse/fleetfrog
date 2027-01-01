import { Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardHandlers } from "../dashboard/dashboardHandlers.ts";
import { HubServices } from "../hubServices.ts";
import { pictureIcon } from "../icons/iconPictures.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AutomationStore } from "./automationStore.ts";
import { PollingStore } from "./pollingStore.ts";

const dashboard = Layer.merge(DashboardHandlers, DashboardAuthenticationLive).pipe(
  Layer.provideMerge(HubServices),
  Layer.provide(testHubConfig({ demo: true, authModeOverride: "none" })),
);

const dashboards = Effect.gen(function* () {
  const first = yield* RpcTest.makeClient(DashboardRpcs);
  const second = yield* RpcTest.makeClient(DashboardRpcs);

  const fleet = (client: typeof first) =>
    client.WatchFleet().pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  const [before, other] = yield* Effect.all([fleet(first), fleet(second)], { concurrency: 2 });
  assert.deepEqual(other.polling, before.polling);
  assert.deepEqual(other.cleanup, before.cleanup);

  const events = first.WatchActivity({ filter: everyActivity, limit: 3 }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map(({ entries }) => entries.map((entry) => entry._tag === "Event" && entry.event)),
  );

  return { first, second, before, current: fleet(second), events };
});

test(
  "older Fleet tabs can see new devices and rename a group without replacing its device with a PNG",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second } = yield* dashboards;

      const group = {
        id: MachineGroupId.make("01000000-0000-4000-8000-000000000000"),
        name: "Studio",
        color: null,
        icon: "device:apple-tv",
      };

      const current = { headers: { [iconHeader]: iconVersion } };
      const picture = pictureIcon(group.icon);
      assert(picture?.startsWith("data:image/png;base64,"));

      for (const version of ["1", "2"]) {
        yield* first.SaveMachineGroup({ group, machines: [] }, current);
        const old = { headers: { [iconHeader]: version } };

        const before = yield* second
          .WatchFleet(undefined, old)
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        assert.deepEqual(before.groups, [{ ...group, icon: picture }]);
        const renamed = { ...group, name: "Cinema", icon: picture };
        yield* second.SaveMachineGroups(
          {
            expected: { groups: before.groups, members: {} },
            next: { groups: [renamed], members: {} },
          },
          old,
        );

        const after = yield* first
          .WatchFleet(undefined, current)
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        assert.deepEqual(after.groups, [{ ...group, name: "Cinema" }]);
        yield* second.SaveMachineGroup(
          { expected: renamed, group: { ...renamed, icon: null }, machines: [] },
          old,
        );

        const cleared = yield* first
          .WatchFleet(undefined, current)
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        assert.deepEqual(cleared.groups, [{ ...renamed, icon: null }]);
      }
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "a dashboard left open keeps the Fleet list when another chooses a logo",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, current } = yield* dashboards;

      const group = {
        id: MachineGroupId.make("01000000-0000-4000-8000-000000000000"),
        name: "Lab",
        color: null,
        icon: "logo:apple",
      };

      yield* first.SaveMachineGroup({ group, machines: [] });
      const earlier = { ...group, icon: null };
      assert.deepEqual((yield* current).groups, [earlier]);
      const renamed = { ...earlier, name: "Orchard" };
      yield* first.SaveMachineGroups({
        expected: { groups: [earlier], members: {} },
        next: { groups: [renamed], members: {} },
      });
      yield* first.SaveMachineGroup({ expected: renamed, group: earlier, machines: [] });
      yield* first.SaveMachineGroup({ group: earlier, machines: [] });

      const modern = yield* second
        .WatchFleet(undefined, { headers: { [iconHeader]: iconVersion } })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      const previous = yield* second
        .WatchFleet(undefined, { headers: { [iconHeader]: "1" } })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(previous.groups, [earlier]);
      assert.deepEqual(modern.groups, [group]);
      yield* second.SaveMachineGroups(
        { expected: { groups: [group], members: {} }, next: { groups: [earlier], members: {} } },
        { headers: { [iconHeader]: iconVersion } },
      );

      const reset = yield* second
        .WatchFleet(undefined, { headers: { [iconHeader]: iconVersion } })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(reset.groups, [earlier]);
      const docker = { ...group, icon: "logo:docker" };
      const fixed = { headers: { [iconHeader]: "1" } };
      yield* second.SaveMachineGroup({ group: docker, machines: [] }, fixed);

      const known = yield* second
        .WatchFleet(undefined, fixed)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(known.groups, [docker]);
      yield* second.SaveMachineGroups(
        { expected: { groups: [docker], members: {} }, next: { groups: [earlier], members: {} } },
        fixed,
      );

      const cleared = yield* second
        .WatchFleet(undefined, fixed)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(cleared.groups, [earlier]);
    }).pipe(Effect.provide(dashboard)),
  ),
);
test(
  "two dashboards editing different intervals from the same report keep both changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, before, current, events } = yield* dashboards;
      yield* first.UpdatePolling({
        patch: { githubSeconds: 420, idleStatusSeconds: before.polling.idleStatusSeconds },
      });
      yield* second.UpdatePolling({ patch: { discoverySeconds: 600 } });

      const expected = { ...before.polling, githubSeconds: 420, discoverySeconds: 600 };
      assert.deepEqual((yield* current).polling, expected);

      const reloaded = yield* PollingStore.use(({ settings }) =>
        SubscriptionRef.get(settings),
      ).pipe(Effect.provide(PollingStore.layer, { local: true }));

      assert.deepEqual(reloaded, expected);
      assert.deepEqual(yield* events, [
        { _tag: "PollingChanged", patch: { discoverySeconds: 600 } },
        { _tag: "PollingChanged", patch: { githubSeconds: 420 } },
      ]);
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "adding an ignored branch twice records one addition and keeps another dashboard's removal",
  liveEffect(() =>
    Effect.gen(function* () {
      const { first, second, before, current, events } = yield* dashboards;
      const [branch, ...remaining] = before.cleanup.ignoredBranches;
      assert(branch);
      yield* first.UpdateCleanup({ change: { branch, ignored: false } });
      yield* second.UpdateCleanup({ change: { branch: "release", ignored: true } });
      yield* first.UpdateCleanup({ change: { branch: "release", ignored: true } });

      assert.deepEqual((yield* current).cleanup.ignoredBranches, [...remaining, "release"]);
      assert.deepEqual(yield* events, [
        { _tag: "CleanupChanged", change: { branch: "release", ignored: true } },
        { _tag: "CleanupChanged", change: { branch, ignored: false } },
      ]);
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "a setting changed inside something that fails never takes effect",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const automation = yield* AutomationStore;

      yield* automation
        .update({ emptyTrashDays: 7 })
        .pipe(
          Effect.andThen(Effect.fail("The approval wasn't saved.")),
          sql.withTransaction,
          Effect.flip,
        );

      assert.match(yield* SubscriptionRef.get(automation.settings), { emptyTrashDays: null });

      yield* automation.update({ emptyTrashDays: 30 }).pipe(sql.withTransaction);
      assert.match(yield* SubscriptionRef.get(automation.settings), { emptyTrashDays: 30 });

      yield* sql`update settings set automation_json=null`;
      yield* automation.update({ emptyTrashDays: null });
      assert.match(yield* SubscriptionRef.get(automation.settings), { emptyTrashDays: null });
    }).pipe(Effect.provide(dashboard)),
  ),
);
