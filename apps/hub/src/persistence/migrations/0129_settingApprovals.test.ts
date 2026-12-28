import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { databaseMigration } from "../migrationHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0129_settingApprovals",
  Effect.gen(function* () {
    const previous = yield* databaseMigration;
    assert.equal(previous, 128);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into settings(id) values(1) on conflict (id) do nothing`;
  }),
);

test(
  "upgrading records the compatibility boundary for connection and backup approvals",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const [key] =
        yield* sql`select approval_revision_key is not null as present from settings where id=1`;

      assert.equal(key?.present, true);
      assert.deepEqual(
        yield* sql`select name from effect_sql_migrations where migration_id = 129`,
        [{ name: "settingApprovals" }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
