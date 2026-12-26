import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CallPreparer } from "../../history/activity/callPreparer.ts";
import { readSkillInsights } from "../../history/insights/readSkillInsights.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-12-01T10:00:00Z";

const upgrade = upgradedTestDatabase(
  "0105_skillLoads",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',${at})`;
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      source_tool: "pi",
      source_session: randomUUID(),
      chain: "a".repeat(64),
      events: 2,
      target: 2,
      started_at: at,
      active_at: at,
      activity_reader: 1,
      activity_events: 2,
      activity_chain: "b".repeat(32),
    })}`;

    const pair = [
      { kind: "call", name: "read", body: '{"path":"skills/prune/SKILL.md"}' },
      { kind: "result", body: "Cut here." },
    ];

    for (const [ordinal, { body, ...details }] of pair.entries()) {
      yield* sql`insert into history_events ${sql.insert({
        owner,
        session,
        ordinal,
        body,
        kind: details.kind,
        details: JSON.stringify({ ...details, at, call: "load", model: null, turn: null }),
      })}`;
    }

    yield* sql`update history_sessions
      set calls_prepared_from=chain || '/' || activity_events::text || '/' || activity_chain`;
  }),
);

test(
  "the preparer picks up old skill loads and purging a session removes their names",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = readSkillInsights(
        { owner, projects: "all" },
        { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC" },
      );

      assert.deepEqual(yield* read, []);
      yield* CallPreparer.use(({ prepareStale }) => prepareStale).pipe(
        Effect.provide(CallPreparer.layer),
      );
      assert.match(yield* read, [
        { skill: "prune", loads: 1, characters: 9, example: { session } },
      ]);
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.deepEqual(yield* sql`select skill from history_skill_loads`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
