import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { MachineGroupStore } from "../../machines/machineGroupStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const id = randomUUID();

const upgrade = upgradedTestDatabase(
  "0188_openIconNames",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into machine_groups(id,name,icon) values (${id},'Lab','logo:docker')`;
  }),
);

test(
  "the hub reads the fixed list and future names after upgrading from 0187",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const groups = yield* MachineGroupStore;
      assert.match(yield* groups.all, [{ icon: "logo:docker" }]);
      yield* sql`update machine_groups set icon='logo:future-logo' where id=${id}`;
      assert.match(yield* groups.all, [{ icon: "logo:future-logo" }]);
    }).pipe(Effect.provide(MachineGroupStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
