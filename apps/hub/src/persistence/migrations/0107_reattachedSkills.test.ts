import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSkillInsights } from "../../history/insights/readSkillInsights.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-12-20T10:00:00Z";

const upgrade = upgradedTestDatabase(
  "0107_reattachedSkills",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',${at})`;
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
      activity_reader: 3,
      activity_events: 1,
      activity_chain: "b".repeat(32),
      calls_prepared_from: "a".repeat(64) + "/1/" + "b".repeat(32),
    })}`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      values (${owner},${session},0,'call','{}','{}')`;
    yield* sql`insert into history_skill_loads(owner,session,ordinal,at,skill,complete,linkable)
      values (${owner},${session},0,${at},'prune',false,true)`;
  }),
);

test(
  "existing loads stay visible with unknown sizes without preparing old sessions again",
  liveEffect(() =>
    Effect.gen(function* () {
      const rows = yield* readSkillInsights(
        { owner, projects: "all" },
        { from: "2026-12-20", to: "2026-12-20", timeZone: "UTC" },
      );

      assert.match(rows, [
        {
          skill: "prune",
          loads: 1,
          measured: 0,
          characters: null,
          additions: 0,
          addedCharacters: 0,
        },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
