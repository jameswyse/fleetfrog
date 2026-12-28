import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0136_insightVisits",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const id = randomUUID();
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${id},'reader@example.test','Reader','user',now())`;
    yield* sql`insert into insight_reports(owner,zone,preset,part,day,version,report)
      values (${id},'Australia/Brisbane','month','tools','2026-12-28','1','{}')`;
  }),
);

test(
  "an existing report counts as opened at midnight in its own time zone",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select report, last_opened='2026-12-27T14:00Z'::timestamptz as midnight
        from insight_reports`,
        [{ report: "{}", midnight: true }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
