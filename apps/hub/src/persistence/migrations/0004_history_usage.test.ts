import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readUsage } from "../../history/readHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const project = randomUUID();
const session = randomUUID();
const partial = randomUUID();

const upgrade = upgradedTestDatabase(
  "0004_history_usage",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    const source = randomUUID();
    yield* sql`insert into history_sessions(owner,session,project,source,machine,events,target,pending)
      values (${owner},${session},${project},${source},'workshop',2,2,0),
             (${owner},${partial},${project},${source},'workshop',0,1,1)`;
    yield* sql`insert into history_parts(owner,session,piece,data) values (${owner},${partial},1,'{')`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,details) values
      (${owner},${session},0,'session','{"kind":"session","at":null,"turn":null,"model":null}'),
      (${owner},${session},1,'usage','{"kind":"usage","at":null,"turn":null,"model":null,"last":null,"request":null,"total":{"input":40,"output":20,"cached":10,"reasoning":3}}')`;
  }),
);

test(
  "existing history supplies project totals and purging it erases the saved counts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const totals = readUsage({ owner, projects: "all" }, { _tag: "Usage" });

      const expected = [
        {
          project,
          sessions: 2,
          incomplete: 1,
          unknown: 1,
          input: 40,
          output: 20,
          cached: 10,
          reasoning: 3,
          byModel: [{ model: null, input: 40, output: 20 }],
        },
      ];

      assert.match(yield* totals, expected);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const reads = sql`select seq_tup_read,idx_tup_fetch from pg_stat_xact_user_tables
            where relid='history_events'::regclass`;

          const before = yield* reads;
          assert.match(yield* totals, expected);
          assert.deepEqual(yield* reads, before);
        }),
      );
      yield* sql`update history_sessions
        set usage_summary=(usage_summary - 'byModel') || '{"version":"1"}'::jsonb`;
      assert.match(yield* totals, expected);
      const saved = yield* sql`select usage_summary from history_sessions where session=${session}`;
      assert.match(saved, [
        {
          usage_summary: {
            reported: true,
            usage: { input: 40, output: 20 },
            byModel: [{ model: null, input: 40, output: 20 }],
          },
        },
      ]);
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.match(yield* totals, [{ project, sessions: 1, input: null, incomplete: 1 }]);
      yield* sql`select purge_codex_session(${owner},${partial})`;
      assert.deepEqual(yield* totals, []);
      assert.deepEqual(yield* sql`select purged,usage_summary from history_sessions`, [
        { purged: true, usage_summary: null },
        { purged: true, usage_summary: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
