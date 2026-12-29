import { randomUUID } from "node:crypto";

import { Deferred, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readUsage } from "../../usage/readUsage.ts";
import { markCodexCopies, UsageCounter } from "../../usage/usageCounter.ts";
import { overlapWrites } from "../testDatabase.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const at = "2026-12-01T10:00:00Z";
const original = randomUUID();
const legacy = randomUUID();
const fork = randomUUID();
const unrelated = randomUUID();
const last = { input: 10, output: 2, cached: 0, reasoning: 0 };

const upgrade = upgradedTestDatabase(
  "0126",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at) values (${owner},'example@example.test','Owner','admin',${at})`;

    for (const session of [original, legacy, fork, unrelated]) {
      const turn = session === original ? legacy : session;

      const time =
        session === original
          ? "2026-12-01T12:00:00Z"
          : session === fork
            ? "2026-12-01T11:00:00Z"
            : at;

      const details = {
        kind: "usage",
        model: "heron",
        at: time,
        turn,
        request: null,
        total: last,
        last,
        ...((session === original || session === fork) && { responseId: "one" }),
      };

      yield* sql`insert into history_sessions(owner,session,events,target,chain,counted_chain,machine,calls_prepared_from) values(${owner},${session},1,1,'counted','counted','shed','prepared')`;
      yield* sql`insert into history_events(owner,session,ordinal,kind,details) values(${owner},${session},0,'usage',${JSON.stringify(details)})`;
      yield* sql`insert into history_responses(owner,session,key,at,output) values(${owner},${session},${JSON.stringify([turn, 10, 2])},${time},2)`;

      if (session === original) {
        continue;
      }

      yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output) values(${owner},${session},${time},'heron',10,0,0,2)`;
    }
  }),
);

test(
  "the background worker recounts 1.3.0 turn keys only for identified Codex reports",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const totals = readUsage(
        { owner, projects: "all" },
        { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC", by: "model" },
      );

      assert.equal((yield* totals).total.input, 30);
      const stale = sql`select session from history_sessions where counted_chain is distinct from chain order by session`;
      yield* sql`update history_sessions set counted_chain=chain`;
      assert.equal(yield* markCodexCopies(), false);
      const identified = [original, fork].toSorted().map((session) => ({ session }));
      assert.deepEqual(yield* stale, identified);
      assert.deepEqual(
        yield* sql`select session from history_sessions where calls_prepared_from is null order by session`,
        identified,
      );
      yield* UsageCounter.use((counter) => counter.countStale).pipe(
        Effect.provide(UsageCounter.layer),
      );
      assert.deepEqual(yield* stale, []);
      assert.equal((yield* totals).total.input, 20);
      assert.deepEqual(yield* sql`select * from pending_codex_counts`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);

test(
  "the hub starts while the Codex upgrade worker waits to mark old sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const started = yield* Deferred.make<void>();

      const start = Effect.gen(function* () {
        yield* UsageCounter;
        yield* Deferred.succeed(started, undefined);
        yield* sql`select session from history_responses where key like '["codex",%'
          and not exists(select 1 from history_sessions where counted_chain is distinct from chain)`.pipe(
          Effect.repeat({ until: (rows) => rows.length === 3 }),
        );
      }).pipe(Effect.provide(UsageCounter.layer));

      yield* overlapWrites(
        sql`select session from pending_codex_counts for update`,
        start,
        Deferred.await(started),
      );
      assert.deepEqual(yield* sql`select * from pending_codex_counts`, []);
      assert.deepEqual(yield* sql`select sum(input)::integer as input from history_usage`, [
        { input: 20 },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
