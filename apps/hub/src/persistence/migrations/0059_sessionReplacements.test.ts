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
import { readOutline } from "../../history/readConversation.ts";
import { common, header, line, origin } from "../../history/testHistory.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = MachineId.make(randomUUID());
const session = randomUUID();
const transcript = { pieces: 2, chain: "a".repeat(64) };

const events = Array.make(
  { ordinal: 0, kind: "session", body: "/pond", prompt: false },
  { ordinal: 1, kind: "user", body: "Fill the pond", prompt: true },
);

const upgrade = upgradedTestDatabase(
  "0059_sessionReplacements",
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
      target: events.length,
      read_events: events.length,
      prompts: 1,
    })}`;
    yield* sql`insert into history_events ${sql.insert(
      Array.map(events, (event) => ({
        owner,
        session,
        ...event,
        details: JSON.stringify({ ...common, kind: event.kind }),
      })),
    )}`;
  }),
);

test(
  "a session collected before the upgrade keeps its transcript until a new reading replaces it, and a purge removes both",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* AuthSettingsStore.use((auth) =>
        auth.update((settings) => ({ ...settings, passwords: true })),
      );

      const history = yield* HistoryIngest;
      const sql = yield* SqlClient.SqlClient;
      const recording = { session: NativeSessionId.make(session), subagent: null };
      const key = { version: 4, tool: "codex" } as const;

      const outline = readOutline({ owner, projects: "all" }, { session: SessionId.make(session) });

      assert.match(yield* history.positions(machine, { ...key, sessions: [recording] }), {
        positions: [transcript],
        events: eventVersion,
      });

      const queued = line({ ...common, kind: "assistant", body: "Which pump?" });
      const prompt = line({ ...common, kind: "user", body: "Fill the pond" });
      const start = { _tag: "Start", ...key, ...recording, origin } as const;

      const send = (pieces: readonly string[]) =>
        history.append(machine, { ...start, target: 3, pieces });

      assert.equal((yield* send([header, queued]))._tag, "Position");
      assert.match(yield* outline, { moves: [], prompts: [{ ordinal: 1 }] });

      assert.equal((yield* send([header, queued, prompt]))._tag, "Position");
      assert.match(yield* outline, {
        session: { numbering: 1 },
        moves: [[{ from: 1, by: 1 }]],
        prompts: [{ ordinal: 2 }],
      });

      yield* send([header, queued]);
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.deepEqual(yield* sql`select moves from history_sessions`, [{ moves: [] }]);
      assert.deepEqual(yield* sql`select 1 from history_replacement_events`, []);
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
