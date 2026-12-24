import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CallPreparer } from "../../history/activity/callPreparer.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-12-01T10:00:00Z";
const details = { at, turn: null, model: null, kind: "call", call: "one", name: "Bash" };

const upgrade = upgradedTestDatabase(
  "0062_eachProgram",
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
      events: 1,
      target: 1,
      started_at: at,
      active_at: at,
      activity_reader: 1,
      activity_events: 1,
      activity_rows: 0,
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
    yield* sql`insert into history_tool_calls(owner,session,ordinal,at,tool,program,repeated)
      values (${owner},${session},0,${at},'Bash','several',false)`;
    yield* sql`update history_sessions
      set calls_prepared_from=chain || '/' || activity_events::text || '/' || activity_chain`;
  }),
);

test(
  "a call prepared before the upgrade is prepared again with every program it ran",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select calls_prepared from retained_history_sessions`, [
        { calls_prepared: false },
      ]);

      yield* CallPreparer.use(({ prepareStale }) => prepareStale).pipe(
        Effect.provide(CallPreparer.layer),
      );
      assert.deepEqual(yield* sql`select programs from history_tool_calls`, [
        { programs: ["git add", "pnpm test"] },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
