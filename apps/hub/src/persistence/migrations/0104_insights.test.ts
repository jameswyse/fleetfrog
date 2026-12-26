import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CallPreparer } from "../../history/activity/callPreparer.ts";
import {
  readToolInsights,
  readTurnInsights,
  insightsReport,
} from "../../history/insights/readInsights.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-12-01T10:00:00Z";
const details = { at, turn: null, model: null, kind: "call", call: "one", name: "Bash" };

const upgrade = upgradedTestDatabase(
  "0104_insights",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      source_tool: "claude-code",
      source_session: randomUUID(),
      chain: "a".repeat(64),
      events: 2,
      target: 2,
      started_at: at,
      active_at: at,
      activity_reader: 1,
      activity_events: 2,
      activity_rows: 1,
      activity_chain: "b".repeat(32),
    })}`;
    yield* sql`insert into history_events ${sql.insert({
      owner,
      session,
      ordinal: 0,
      kind: "call",
      body: '{"command":"git add . && pnpm test"}',
      details: JSON.stringify(details),
    })}`;
    yield* sql`insert into history_events ${sql.insert({
      owner,
      session,
      ordinal: 1,
      kind: "result",
      body: "zsh: command not found: pnpm",
      details: JSON.stringify({
        at: "2026-12-01T10:00:04Z",
        turn: null,
        model: null,
        kind: "result",
        call: "one",
      }),
    })}`;
    yield* sql`insert into history_activity ${sql.insert({
      owner,
      session,
      source: "log",
      kind: "tool",
      key: "one",
      event: 0,
      reader: 1,
      at,
      details: JSON.stringify({ outcome: "failed", exitCode: 127, error: null }),
    })}`;
    yield* sql`insert into history_activity(owner,session,reader,source,kind,key,event,at,until,details)
      values (${owner},${session},1,'log','turn','one',0,${at},'2026-12-01T10:00:10Z','{"outcome":"finished"}')`;
    yield* sql`insert into history_tool_calls(owner,session,ordinal,at,tool,programs,outcome,repeated)
      values (${owner},${session},0,${at},'Bash','{git add,pnpm test}','failed',false)`;
    yield* sql`update history_sessions
      set calls_prepared_from=chain || '/' || activity_events::text || '/' || activity_chain`;
  }),
);

test(
  "an upgrade leaves timing work to the background preparer and a purge removes the examples",
  liveEffect(() =>
    Effect.gen(function* () {
      const reader = { owner, projects: "all" } as const;
      const period = { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC" };

      const read = Effect.all({
        tools: readToolInsights(reader, period),
        turns: readTurnInsights(reader, period),
      }).pipe(Effect.map(insightsReport));

      assert.match(yield* read, { uncounted: 1, current: { tools: [], models: [] } });
      yield* CallPreparer.use(({ prepareStale }) => prepareStale).pipe(
        Effect.provide(CallPreparer.layer),
      );
      const report = yield* read;
      assert.match(report, {
        uncounted: 0,
        current: { tools: [{ duration: 4000, failed: 1, failure: { session } }] },
      });
      assert.match(
        report.current.time.find((row) => row.by === "total"),
        { duration: 10000, tools: 4000 },
      );
      const sql = yield* SqlClient.SqlClient;
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.match(yield* read, { uncounted: 0, current: { time: [], models: [], tools: [] } });
    }).pipe(Effect.provide(upgrade)),
  ),
);
