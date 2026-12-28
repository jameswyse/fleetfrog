import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0128_cleanupBatches",
  Effect.gen(function* () {
    const previous = yield* databaseMigration;
    assert(previous !== null && previous < 128);
  }),
);

test(
  "upgrading records the compatibility boundary for Clean up batches",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 128`,
        [{ name: "cleanupBatches" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
