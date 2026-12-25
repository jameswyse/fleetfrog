import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const id = randomUUID();

const upgrade = upgradedTestDatabase(
  "0096_diskUse",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines ${sql.insert({
      id,
      token_hash: id,
      info_json: "{}",
      discovery_roots_json: "[]",
      paired_at: "2026-01-01T00:00:00.000Z",
    })}`;
  }),
);

test(
  "a machine paired before the upgrade keeps one measurement, which goes when the machine does",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const count = sql`select count(*)::integer as count from disk_use`;

      assert.deepEqual(yield* count, [{ count: 0 }]);
      yield* sql`insert into disk_use(machine_id, measurement_json) values (${id}, '{}')`;
      assert.deepEqual(yield* count, [{ count: 1 }]);
      yield* sql`delete from machines where id = ${id}`;
      assert.deepEqual(yield* count, [{ count: 0 }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
