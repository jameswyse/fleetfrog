import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { SandboxesPlaceStore } from "../sandboxes/sandboxesPlaceStore.ts";
import { MachineGroupStore } from "./machineGroupStore.ts";
import { MachineStore } from "./machineStore.ts";
import { saveMachineGroups } from "./saveMachineGroups.ts";

const Stores = Layer.merge(MachineStore.layer, MachineGroupStore.layer).pipe(
  Layer.provide(TestDatabase),
);

const pair = Effect.fnUntraced(function* (hostname: string) {
  const id = MachineId.make(randomUUID());

  yield* MachineStore.use((machines) =>
    Effect.flatMap(DateTime.now, (pairedAt) =>
      machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id,
        tokenHash: hostname,
        info: {
          hostname,
          prettyName: null,
          platform: "linux",
          homeDirectory: "/home/dev",
          agentVersion: "1.0.0",
          agentRuntime: "rust",
          githubCli: { _tag: "Unavailable", reason: "" },
          system: null,
        },
        discoveryRoots: [],
        pairedAt,
      }),
    ),
  );

  return id;
});

const groupOf = (id: MachineId) =>
  MachineStore.use((machines) => Effect.map(machines.find(id), ({ groupId }) => groupId));

const saved = MachineGroupStore.use(({ all }) => all);

const group = (name: string) => ({
  id: MachineGroupId.make(randomUUID()),
  name,
  color: "teal" as const,
  icon: "server",
});

test(
  "saving a group moves its machines and deleting it leaves them ungrouped",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;
      const [nas, router] = [yield* pair("nas"), yield* pair("router")];
      const homelab = group("Homelab");
      const network = group("Network");

      yield* groups.save({ group: homelab, machines: [nas, router] });
      yield* groups.save({ group: network, machines: [router] });
      assert.deepEqual([yield* groupOf(nas), yield* groupOf(router)], [homelab.id, network.id]);

      const renamed = { ...homelab, name: "Servers", color: null, icon: null };

      yield* groups.save({ group: renamed, machines: [] });
      assert.equal(yield* groupOf(nas), null);
      assert.deepEqual(yield* saved, [renamed, network]);

      yield* groups.remove(network.id);
      assert.equal(yield* groupOf(router), null);
      assert.deepEqual(yield* saved, [renamed]);
    }).pipe(Effect.provide(Stores)),
  ),
);

test(
  "a name another group uses is refused without changing either group",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;
      const nas = yield* pair("nas");
      const homelab = group("Homelab");
      const cloud = group("Cloud");

      yield* groups.save({ group: homelab, machines: [nas] });
      yield* groups.save({ group: cloud, machines: [] });

      const refused = yield* groups
        .save({ group: { ...cloud, name: "HOMELAB" }, machines: [nas] })
        .pipe(Effect.flip);

      assert.equal(refused._tag, "MachineGroupNameTaken");
      assert.equal(yield* groupOf(nas), homelab.id);
      assert.deepEqual(yield* saved, [homelab, cloud]);

      yield* groups.save({ group: { ...homelab, name: "homelab" }, machines: [nas] });
      assert.deepEqual(yield* saved, [{ ...homelab, name: "homelab" }, cloud]);
    }).pipe(Effect.provide(Stores)),
  ),
);

test(
  "groups keep the order they were arranged in, with ones the arrangement left out after it",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;

      const [cloud, homelab, network, office] = [
        group("Cloud"),
        group("Homelab"),
        group("Network"),
        group("Office"),
      ];

      yield* Effect.forEach([cloud, homelab, network], (each) =>
        groups.save({ group: each, machines: [] }),
      );
      yield* groups.arrange([network.id, MachineGroupId.make(randomUUID()), cloud.id]);
      assert.deepEqual(yield* saved, [network, cloud, homelab]);

      yield* groups.save({ group: office, machines: [] });
      yield* groups.save({ group: { ...cloud, color: null }, machines: [] });
      assert.deepEqual(yield* saved, [network, { ...cloud, color: null }, homelab, office]);
    }).pipe(Effect.provide(Stores)),
  ),
);

test(
  "a group rename preserves newer moves and a stale membership change rolls back the edit",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;
      const nas = yield* pair("nas");
      const first = group("Work");
      const second = group("Home");
      yield* groups.save({ group: first, machines: [nas] });
      yield* groups.save({ group: second, machines: [nas] });
      const renamed = { ...first, name: "Office" };
      yield* groups.save({
        group: renamed,
        expected: first,
        machines: [nas],
        membershipChanges: [],
      });
      assert.equal(yield* groupOf(nas), second.id);

      const stale = yield* Effect.flip(
        groups.save({
          group: first,
          expected: renamed,
          machines: [],
          membershipChanges: [{ machineId: nas, groupId: first.id }],
        }),
      );

      assert.equal(stale._tag, "MachineGroupChanged");
      assert.deepEqual(yield* saved, [renamed, second]);
      assert.equal(yield* groupOf(nas), second.id);
      yield* groups.save({
        group: renamed,
        expected: renamed,
        machines: [nas],
        membershipChanges: [{ machineId: nas, groupId: second.id }],
      });
      assert.equal(yield* groupOf(nas), first.id);
      yield* groups.save({
        group: renamed,
        expected: renamed,
        machines: [],
        membershipChanges: [{ machineId: nas, groupId: first.id }],
      });
      assert.equal(yield* groupOf(nas), null);
    }).pipe(Effect.provide(Stores)),
  ),
);

test(
  "an open editor cannot revert another writer's changes or bring back a deleted machine group",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;
      const expected = group("Work");
      const updated = { ...expected, color: null };

      const rename = groups.save({
        group: { ...expected, name: "Office" },
        expected,
        machines: [],
      });

      yield* groups.save({ group: expected, machines: [] });
      yield* groups.save({ group: updated, expected, machines: [] });
      assert.equal((yield* Effect.flip(rename))._tag, "MachineGroupChanged");
      assert.deepEqual(yield* saved, [updated]);
      yield* groups.remove(expected.id);
      assert.equal((yield* Effect.flip(rename))._tag, "MachineGroupChanged");
      assert.deepEqual(yield* saved, []);
    }).pipe(Effect.provide(Stores)),
  ),
);

test(
  "one group edit swaps names, moves machines and refuses stale edits",
  testEffect(() =>
    Effect.gen(function* () {
      const save = yield* saveMachineGroups;
      const nas = yield* pair("nas");
      const home = group("Home");
      const cloud = group("Cloud");
      const expected = { groups: [], members: {}, sandboxesBefore: null };

      const initial = {
        groups: [home, cloud],
        members: { [nas]: home.id },
        sandboxesBefore: home.id,
      };

      yield* save({ expected, next: initial });
      assert.equal(yield* groupOf(nas), home.id);

      const edited = {
        groups: [
          { ...cloud, name: "Home" },
          { ...home, name: "Cloud" },
        ],
        members: { [nas]: cloud.id },
        sandboxesBefore: cloud.id,
      };

      yield* save({ expected: initial, next: edited });
      const stale = yield* Effect.flip(save({ expected: initial, next: expected }));
      assert.equal(stale._tag, "MachineGroupChanged");
      assert.deepEqual(yield* saved, edited.groups);
      assert.equal(yield* groupOf(nas), cloud.id);

      yield* MachineStore.use((store) => store.setGroup({ machineId: nas, groupId: null }));
      assert.equal(
        (yield* Effect.flip(save({ expected: edited, next: expected })))._tag,
        "MachineGroupChanged",
      );
      assert.deepEqual(yield* saved, edited.groups);
      yield* save({ expected: { ...edited, members: {} }, next: expected });
      assert.deepEqual(yield* saved, []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(MachineStore.layer, MachineGroupStore.layer, SandboxesPlaceStore.layer).pipe(
          Layer.provideMerge(TestDatabase),
        ),
      ),
    ),
  ),
);
