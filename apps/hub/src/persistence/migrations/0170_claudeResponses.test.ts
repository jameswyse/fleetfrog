import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0170_claudeResponses",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const tool of ["claude-code", "codex"]) {
      const session = randomUUID();
      yield* sql`insert into history_sessions(owner,session,machine,source_tool,source_session,events,target,chain,counted_chain,calls_prepared_from)
        values (${owner},${session},'shed',${tool},${session},2,2,'a','a','b')`;
    }
  }),
);

test(
  "upgrading queues only Claude sessions for recounting usage and prompt costs",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select source_tool,counted_chain,calls_prepared_from from history_sessions where owner=${owner} order by source_tool`,
        [
          { source_tool: "claude-code", counted_chain: null, calls_prepared_from: null },
          { source_tool: "codex", counted_chain: "a", calls_prepared_from: "b" },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
