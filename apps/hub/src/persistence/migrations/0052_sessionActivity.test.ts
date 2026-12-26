import { randomUUID } from "node:crypto";

import { Array, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { eventVersion } from "@fleetfrog/protocol/agent/history";
import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../../auth/authSettingsStore.ts";
import { HistoryIngest } from "../../history/historyIngest.ts";
import { readConversation } from "../../history/readConversation.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = MachineId.make(randomUUID());
const session = randomUUID();
const at = "2026-09-01T10:00:00Z";
const transcript = { pieces: 4, chain: "a".repeat(64) };
const failed = { outcome: "failed", exitCode: 1 } as const;

const events = Array.make(
  { kind: "session", body: "/pond", details: {} },
  { kind: "call", body: "{}", details: { call: "pump", name: "shell" } },
  { kind: "result", body: "Exit code 1\nleaking", details: { call: "pump" } },
  { kind: "user", body: "This session continues an earlier one", details: {} },
);

const upgrade = upgradedTestDatabase(
  "0052_sessionActivity",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at,owner)
      values (${machine},'hash','{}','[]','2026-01-01T00:00:00.000Z',${owner})`;
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine,
      ...transcript,
      events: events.length,
      target: transcript.pieces,
      read_events: events.length,
      prompts: 1,
      worked: 240_000,
      started_at: at,
      active_at: at,
    })}`;
    yield* sql`insert into history_events ${sql.insert(
      Array.map(events, ({ kind, body, details }, ordinal) => ({
        owner,
        session,
        ordinal,
        kind,
        body,
        prompt: kind === "user",
        details: JSON.stringify({ at, turn: null, model: null, kind, ...details }),
      })),
    )}`;
  }),
);

test(
  "a session collected before an upgrade keeps its working time, takes its activity without being sent again, and loses both when purged",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* AuthSettingsStore.use((auth) =>
        auth.update((settings) => ({ ...settings, passwords: true })),
      );

      const history = yield* HistoryIngest;
      const key = { version: 4, tool: "codex" } as const;
      const recording = { session: NativeSessionId.make(session), subagent: null };

      const read = readConversation(
        { owner, projects: "all" },
        { session: SessionId.make(session), from: 0 },
      ).pipe(Effect.map(({ entries }) => entries));

      assert.match(yield* read, [{ failure: failed }, { kind: "result" }, { kind: "user" }]);

      const sql = yield* SqlClient.SqlClient;

      const kept = sql`select prompts,worked::integer as worked,activity_rows as rows,
          (select count(*)::integer from history_activity) as stored
        from history_sessions`;

      assert.deepEqual(yield* kept, [{ prompts: 1, worked: 240_000, rows: 0, stored: 0 }]);

      const from = { reader: 0, events: 0, rows: 0, chain: "" };

      assert.deepEqual(yield* history.positions(machine, { ...key, sessions: [recording] }), {
        _tag: "Positions",
        positions: [transcript],
        activity: [from],
        events: eventVersion,
      });

      const to = { reader: 1, events: events.length, rows: 2, chain: "b".repeat(32) };

      const saved = yield* history.saveActivity(machine, {
        ...key,
        ...recording,
        transcript,
        from: { ...from, reader: 1 },
        to,
        rows: [
          { kind: "tool", key: "pump", event: 1, outcome: "denied" },
          { kind: "compaction", key: "one", event: 3 },
        ],
      });

      assert.deepEqual(saved, { _tag: "Position", position: to });
      assert.match(yield* read, [
        { failure: { outcome: "denied" } },
        { kind: "result" },
        { kind: "compaction" },
      ]);

      assert.deepEqual(yield* kept, [{ prompts: 0, worked: 240_000, rows: 2, stored: 2 }]);

      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.deepEqual(yield* kept, [{ prompts: 0, worked: 0, rows: 0, stored: 0 }]);
    }).pipe(
      Effect.provide(
        HistoryIngest.layer.pipe(
          Layer.provideMerge(AuthSettingsStore.layer),
          Layer.provide(testHubConfig()),
          Layer.provideMerge(upgrade),
        ),
      ),
    ),
  ),
);
