import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();

const upgrade = upgradedTestDatabase(
  "0140_storageAllowance",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;
  }),
);

test(
  "existing users have unlimited Library storage after the upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select storage_allowance_bytes from users where id=${owner}`, [
        { storage_allowance_bytes: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
