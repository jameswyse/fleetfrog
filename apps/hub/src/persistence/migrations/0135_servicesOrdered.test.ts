import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0135_servicesOrdered",
  Effect.gen(function* () {
    const previous = yield* databaseMigration;
    assert(previous !== null && previous < 135);
  }),
);

test(
  "upgrading records the compatibility boundary for project service order",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 135`,
        [{ name: "servicesOrdered" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
