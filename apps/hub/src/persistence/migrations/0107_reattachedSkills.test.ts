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
const excerpt = randomUUID();
const full = randomUUID();
const omitted = randomUUID();
const at = "2026-12-20T10:00:00Z";

const upgrade = upgradedTestDatabase(
  "0107_reattachedSkills",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',${at})`;

    for (const [session, cmd, result] of [
      [excerpt, "head -c 4 /skills/prune/SKILL.md", "Cut."],
      [full, "cat /skills/plant/SKILL.md", "Sow."],
      [omitted, "cat /skills/water/SKILL.md", "[omitted]"],
      [randomUUID(), "cat notes.md", "Note"],
    ] as const) {
      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        source_tool: "codex",
        source_session: randomUUID(),
        chain: "a".repeat(64),
        events: 2,
        target: 2,
        started_at: at,
        active_at: at,
        activity_reader: 3,
        activity_events: 2,
        activity_chain: "b".repeat(32),
        calls_prepared_from: "a".repeat(64) + "/2/" + "b".repeat(32),
      })}`;

      const events = [
        { kind: "call", name: "exec_command", body: JSON.stringify({ cmd }) },
        { kind: "result", body: result },
      ];

      for (const [ordinal, { body, ...details }] of events.entries()) {
        yield* sql`insert into history_events ${sql.insert({
          owner,
          session,
          ordinal,
          body,
          kind: details.kind,
          details: JSON.stringify({ ...details, at, call: "load", model: null, turn: null }),
        })}`;
      }
    }

    yield* sql`insert into history_skill_loads(owner,session,ordinal,at,skill,characters,complete,linkable)
      values (${owner},${excerpt},0,${at},'prune',4,false,true),
             (${owner},${full},0,${at},'plant',4,true,true),
             (${owner},${omitted},0,${at},'water',null,false,true)`;
  }),
);

test(
  "only incomplete skill loads with a recorded size need preparation to count excerpts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select session from retained_history_sessions where not calls_prepared`,
        [{ session: excerpt }],
      );

      const read = readSkillInsights(
        { owner, projects: "all" },
        { from: "2026-12-20", to: "2026-12-20", timeZone: "UTC" },
      );

      const plant = { skill: "plant", measured: 1, latest: 4, average: 4 };
      const water = { skill: "water", measured: 0, latest: null, average: null };
      assert.match(yield* read, [plant, water]);
      yield* CallPreparer.use(({ prepareStale }) => prepareStale).pipe(
        Effect.provide(CallPreparer.layer),
      );
      assert.match(yield* read, [
        plant,
        {
          skill: "prune",
          loads: 1,
          measured: 1,
          characters: 4,
          latest: null,
          average: 4,
          additions: 0,
          addedCharacters: 0,
        },
        water,
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
