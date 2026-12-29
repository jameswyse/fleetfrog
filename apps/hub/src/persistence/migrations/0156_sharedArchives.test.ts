import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

test(
  "an existing installation starts with an empty shared archive catalogue",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select id, run_id, source_machine_id, source_machine, share, record_json, archived_at from shared_archives`,
        [],
      );
    }).pipe(Effect.provide(upgradedTestDatabase("0156_sharedArchives", Effect.void))),
  ),
);
