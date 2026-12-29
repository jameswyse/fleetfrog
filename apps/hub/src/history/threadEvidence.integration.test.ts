import { randomUUID } from "node:crypto";

import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { updateThreads } from "./threadEvidence.ts";

test(
  "a generic plan checks each copied send without reading every tool call in the session",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const copies = Array.makeBy(5, () => SessionId.make(randomUUID()));
      const at = "2026-01-01T00:00:00Z";

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin',${at})`;
      yield* sql`insert into history_sessions(owner,session,machine,started_at)
        select ${owner},session,${randomUUID()},${at}::timestamptz
        from (select unnest(${copies}::uuid[]) as session
          union all select gen_random_uuid() from generate_series(1,495)) sessions`;
      yield* sql`insert into history_thread_evidence(owner,session,ordinal,call,message,sent_at)
        select owner,session,i,'call-'||i,
          md5(case when session=any(${copies}::uuid[]) then i::text else session::text||i end),started_at
        from history_sessions cross join lateral generate_series(1,
          case when session=any(${copies}::uuid[]) then 100 else 4 end) i`;
      yield* sql`insert into history_activity(owner,session,event,reader,source,kind,key,details)
        select owner,session,i,1,'log','tool','call-'||i,'{"outcome":"ok"}'
        from history_sessions cross join lateral generate_series(1,
          case when session=any(${copies}::uuid[]) then 1600 else 10 end) i`;
      yield* sql`analyze history_sessions,history_thread_evidence,history_activity`;

      const update = updateThreads(owner, { changed: copies, reread: [], evidence: [] });

      const callsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
        from pg_stat_xact_user_tables where relid='history_activity'::regclass`.pipe(
        Effect.map(([calls]) => Number(calls?.read)),
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let run = 0; run < 5; run++) {
            yield* update;
          }

          yield* sql`set local plan_cache_mode=force_generic_plan`;
          const before = yield* callsRead;
          yield* update;
          const read = (yield* callsRead) - before;
          assert(read > 0 && read < 1000, `${read} activity rows read for 500 sends`);
        }),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
