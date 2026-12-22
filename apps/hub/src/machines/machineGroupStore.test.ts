import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { MachineGroupStore } from "./machineGroupStore.ts";
import { MachineStore } from "./machineStore.ts";

const Stores = Layer.merge(MachineStore.layer, MachineGroupStore.layer).pipe(
  Layer.provide(TestDatabase),
);

const pair = Effect.fnUntraced(function* (hostname: string) {
  const id = MachineId.make(randomUUID());

  yield* MachineStore.use((machines) =>
    Effect.flatMap(DateTime.now, (pairedAt) =>
      machines.create({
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

const saved = MachineGroupStore.use(({ all }) =>
  Effect.map(all, (groups) => groups.toSorted((a, b) => a.name.localeCompare(b.name))),
);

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
      assert.deepEqual(yield* saved, [network, renamed]);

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
      assert.deepEqual(yield* saved, [cloud, homelab]);

      yield* groups.save({ group: { ...homelab, name: "homelab" }, machines: [nas] });
      assert.deepEqual(yield* saved, [cloud, { ...homelab, name: "homelab" }]);
    }).pipe(Effect.provide(Stores)),
  ),
);
