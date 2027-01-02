import { randomUUID } from "node:crypto";

import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { placeThreads } from "./currentThreads.ts";
import { updateThreads } from "./threadEvidence.ts";

test(
  "thread placement visits changed sessions and their thread peers without reading the whole history",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const changed = SessionId.make(randomUUID());
      const peer = SessionId.make(randomUUID());

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00Z')`;
      yield* sql`insert into history_sessions(owner,session)
        select ${owner},unnest(${[changed, peer]}::uuid[])
        union all select ${owner},gen_random_uuid() from generate_series(1,2000)`;
      yield* sql`insert into history_threads(owner,session,thread)
        select owner,session,case session
          when ${changed} then 'orchard' when ${peer} then 'pond' else session::text end
        from history_sessions`;
      yield* sql`analyze history_sessions,history_threads`;

      const sessionsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
        from pg_stat_xact_user_tables where relid='history_sessions'::regclass`.pipe(
        Effect.map(([stats]) => Number(stats?.read)),
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const before = yield* sessionsRead;
          yield* placeThreads(owner, [changed], ["pond"]);
          const read = (yield* sessionsRead) - before;

          assert(read > 0 && read < 100, `${read} session rows read to place two sessions`);
        }),
      );

      assert.deepEqual(
        yield* sql`select thread from history_threads where current order by thread`,
        [{ thread: "orchard" }, { thread: "pond" }],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a generic plan checks copied sends without scanning unrelated messages or tool calls",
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
          case when session=any(${copies}::uuid[]) then 100 else 10 end) i`;
      yield* sql`insert into history_activity(owner,session,event,reader,source,kind,key,details)
        select owner,session,i,1,'log','tool','call-'||i,'{"outcome":"ok"}'
        from history_sessions cross join lateral generate_series(1,
          case when session=any(${copies}::uuid[]) then 1600 else 10 end) i`;
      yield* sql`analyze history_sessions,history_thread_evidence,history_activity`;

      const update = updateThreads(owner, { changed: copies, reread: [], evidence: [] });

      const rowsRead = (table: string) =>
        sql`select (seq_tup_read+idx_tup_fetch)::integer as read
          from pg_stat_xact_user_tables where relid=${table}::regclass`.pipe(
          Effect.map(([stats]) => Number(stats?.read)),
        );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let run = 0; run < 5; run++) {
            yield* update;
          }

          yield* sql`set local plan_cache_mode=force_generic_plan`;
          const callsBefore = yield* rowsRead("history_activity");
          const evidenceBefore = yield* rowsRead("history_thread_evidence");
          yield* update;
          const calls = (yield* rowsRead("history_activity")) - callsBefore;
          const evidence = (yield* rowsRead("history_thread_evidence")) - evidenceBefore;
          assert(calls > 0 && calls < 1000, `${calls} activity rows read for 500 sends`);
          assert(evidence > 0 && evidence < 3000, `${evidence} evidence rows read for 500 sends`);
        }),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "children of a busy thread share one lookup but choose their own starter",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const at = "2026-01-01T00:00:00Z";
      const parents = Array.makeBy(40, () => SessionId.make(randomUUID()));
      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin',${at})`;
      yield* sql`insert into history_sessions(owner,session,started_at,responded_at,active_at)
        select ${owner},session,start,start,start+interval '1 hour'
        from unnest(${parents}::uuid[]) with ordinality as parent(session,i)
        cross join lateral (select ${at}::timestamptz+i*interval '1 hour' as start) times`;
      yield* sql`insert into history_sessions(owner,session,sender,started_at)
        select ${owner},gen_random_uuid(),'orchard',started_at+i*interval '1 minute'
        from history_sessions cross join generate_series(1,10) i`;
      yield* sql`analyze history_sessions`;

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* updateThreads(owner, {
            changed: parents,
            reread: [],
            evidence: parents.map((session) => ({
              session,
              thread: "orchard",
              ordinal: 0,
              call: session,
            })),
          });

          const [stats] = yield* sql`select (seq_tup_read+idx_tup_fetch)::integer as read
            from pg_stat_xact_user_tables where relid='history_threads'::regclass`;

          const read = Number(stats?.read);

          assert(read > 0 && read < 4000, `${read} thread rows read for 400 children`);
        }),
      );

      assert.deepEqual(
        yield* sql`select count(*)::integer as matched
          from history_sessions child join history_sessions parent
            on parent.owner=child.owner and parent.session=child.started_by
          where child.sender='orchard' and child.started_at>parent.responded_at
            and child.started_at<parent.active_at`,
        [{ matched: 400 }],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "matching threads puts the transaction's memory limit back to the default",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const session = SessionId.make(randomUUID());

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00Z')`;
      yield* sql`insert into history_sessions(owner,session) values (${owner},${session})`;

      const memory = sql`select current_setting('work_mem') as memory`;

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const before = yield* memory;
          yield* updateThreads(owner, { changed: [session], reread: [], evidence: [] });
          assert.deepEqual(yield* memory, before);
        }),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
