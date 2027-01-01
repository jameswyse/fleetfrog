import { randomUUID } from "node:crypto";

import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { versionReceipt } from "../library/libraryAuthors.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { receiptSessions } from "./receiptSources.ts";

test(
  "finding the sessions behind several saves doesn't read unrelated receipts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const session = randomUUID();
      const saves = Array.makeBy(5, () => ({ id: randomUUID(), item_id: randomUUID() }));

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00Z')`;
      yield* sql`insert into history_sessions(owner,session,events) values (${owner},${session},5000)`;
      yield* sql`insert into history_events(owner,session,ordinal,kind,details,body,record_receipts)
        select ${owner},${session},i,'call','{"name":"library_save"}','',
          array['library:'||gen_random_uuid()]
        from generate_series(100,4000) i`;
      yield* sql`insert into history_events(owner,session,ordinal,kind,details,body,record_receipts)
        select ${owner},${session},i,'call','{"name":"library_save"}','',array['library:'||id]
        from unnest(${saves.map(({ id }) => id)}::uuid[]) with ordinality saved(id,i)`;
      yield* sql`analyze history_sessions,history_events`;

      const receiptsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
        from pg_stat_xact_user_tables where relid='history_events'::regclass`.pipe(
        Effect.map(([stats]) => Number(stats?.read)),
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const before = yield* receiptsRead;

          const found = yield* receiptSessions(
            sql,
            versionReceipt(sql),
            null,
            sql`select id,item_id,${owner}::text as owner,now() as started_at
              from jsonb_to_recordset(${JSON.stringify(saves)}::jsonb) as saved(id uuid,item_id uuid)`,
          );

          const read = (yield* receiptsRead) - before;

          assert.deepEqual(
            new Set(found.map(({ link }) => link)),
            new Set(saves.map(({ id }) => id)),
          );
          assert(found.every((row) => row.session === session));
          assert(read > 0 && read < 100, `${read} events read for 5 saves`);
        }),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
