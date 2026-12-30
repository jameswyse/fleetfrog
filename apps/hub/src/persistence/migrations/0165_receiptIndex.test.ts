import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const session = randomUUID();
const receipt = `library:${randomUUID()}:${randomUUID()}`;

const upgrade = upgradedTestDatabase(
  "0165_receiptIndex",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00Z')`;
    yield* sql`insert into history_sessions(owner,session) values (${owner},${session})`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,details,record_receipts)
      values (${owner},${session},0,'result','{}',array[${receipt}])`;
  }),
);

test(
  "existing and new receipts are searchable without pending index pages",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into history_events(owner,session,ordinal,kind,details,record_receipts)
        values (${owner},${session},1,'result','{}',array[${receipt}])`;

      assert.deepEqual(
        yield* sql`select ordinal from history_events where record_receipts && array[${receipt}]
          order by ordinal`,
        [{ ordinal: 0 }, { ordinal: 1 }],
      );
      assert.deepEqual(
        yield* sql`select gin_clean_pending_list('history_records')::integer as pages`,
        [{ pages: 0 }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
