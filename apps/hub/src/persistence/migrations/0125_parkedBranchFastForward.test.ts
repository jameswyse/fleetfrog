import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0125_parkedBranchFastForward",
  Effect.gen(function* () {
    assert.equal(yield* databaseMigration, 124);
  }),
);

test(
  "upgrading from session origins records the parked branch compatibility boundary",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 125`,
        [{ name: "parkedBranchFastForward" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
