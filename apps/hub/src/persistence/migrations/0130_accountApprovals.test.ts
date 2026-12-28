import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0130_accountApprovals",
  Effect.gen(function* () {
    const previous = yield* databaseMigration;
    assert(previous !== null && previous < 130);
  }),
);

test(
  "upgrading records the compatibility boundary for personal approvals",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 130`,
        [{ name: "accountApprovals" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
