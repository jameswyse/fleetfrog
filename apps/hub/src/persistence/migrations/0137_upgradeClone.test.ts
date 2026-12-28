import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0137_upgradeClone",
  Effect.gen(function* () {
    const previous = yield* databaseMigration;
    assert(previous !== null && previous < 137);
  }),
);

test(
  "upgrading records the compatibility boundary for undoing an upgrade from a database clone",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 137`,
        [{ name: "upgradeClone" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
