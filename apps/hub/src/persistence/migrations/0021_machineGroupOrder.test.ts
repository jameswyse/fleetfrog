import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineGroupStore } from "../../machines/machineGroupStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const group = (name: string) => ({
  id: MachineGroupId.make(randomUUID()),
  name,
  color: "teal" as const,
  icon: "server",
});

const [workstations, cloud, homelab] = [group("Workstations"), group("cloud"), group("Homelab")];

const upgrade = upgradedTestDatabase(
  "0021_machineGroupOrder",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into machine_groups ${sql.insert([workstations, cloud, homelab])}`;
  }),
);

test(
  "an upgrade keeps groups in the order they were shown, by name, and puts a new one last",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = yield* MachineGroupStore;
      const added = group("Attic");

      assert.deepEqual(yield* groups.all, [cloud, homelab, workstations]);
      yield* groups.save({ group: added, machines: [] });
      assert.deepEqual(yield* groups.all, [cloud, homelab, workstations, added]);
    }).pipe(Effect.provide(MachineGroupStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
