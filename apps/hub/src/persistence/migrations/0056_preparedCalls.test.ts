import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CallPreparer } from "../../history/activity/callPreparer.ts";
import { readActivity } from "../../history/activity/readActivity.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-09-01T10:00:00Z";

const events = [
  { kind: "session", body: "/pond", details: {} },
  { kind: "call", body: '{"command":"git push"}', details: { call: "one", name: "Bash" } },
  { kind: "result", body: "Rejected", details: { call: "one" } },
];

const upgrade = upgradedTestDatabase(
  "0056_preparedCalls",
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
      events: events.length,
      target: events.length,
      started_at: at,
      active_at: at,
      activity_reader: 1,
      activity_events: events.length,
      activity_rows: 1,
      activity_chain: "b".repeat(32),
    })}`;

    for (const [ordinal, { kind, body, details }] of events.entries()) {
      yield* sql`insert into history_events ${sql.insert({
        owner,
        session,
        ordinal,
        kind,
        body,
        details: JSON.stringify({ at, turn: null, model: null, kind, ...details }),
      })}`;
    }

    yield* sql`insert into history_activity(owner,session,event,reader,source,kind,key,details)
      values (${owner},${session},1,1,'log','tool','one','{"outcome":"denied"}')`;
  }),
);

test(
  "a session collected before the upgrade waits to be prepared, then counts, and a purge erases its calls",
  liveEffect(() =>
    Effect.gen(function* () {
      const read = readActivity(
        { owner, projects: "all" },
        {
          count: "calls",
          by: "program",
          order: "denied",
          limit: 10,
          from: "2026-09-01",
          to: "2026-09-01",
          timeZone: "UTC",
        },
      );

      assert.match(yield* read, { total: { calls: 0 }, uncounted: 1 });

      const preparer = Layer.build(CallPreparer.layer).pipe(
        Effect.flatMap((services) =>
          CallPreparer.use(({ prepareStale }) => prepareStale).pipe(Effect.provide(services)),
        ),
      );

      yield* preparer;
      assert.match(yield* read, {
        total: { calls: 1, denied: 1 },
        groups: [{ id: "git push", example: { session, from: 1 } }],
        uncounted: 0,
      });

      const sql = yield* SqlClient.SqlClient;
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.deepEqual(yield* sql`select 1 from history_tool_calls`, []);
      assert.match(yield* read, { total: { calls: 0 }, groups: [], uncounted: 0 });
    }).pipe(Effect.provide(upgrade)),
  ),
);
