import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { placeScratchSessions } from "../../history/matchSessions.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const first = randomUUID();
const scratch = randomUUID();

const upgrade = upgradedTestDatabase(
  "0124_sessionOrigins",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,events,target,read_events,folder)
      values (${owner},${first},5,5,5,'/orchard'),
        (${owner},${scratch},3,3,3,${`/tmp/claude-501/-orchard/${first}/scratchpad`})`;
  }),
);

test(
  "the upgrade revisits scratchpads locally, leaves existing forks unknown and clears origins on purge",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select events,read_events as read,fork_of as source from history_sessions order by events`,
        [
          { events: 3, read: 0, source: null },
          { events: 5, read: 5, source: null },
        ],
      );
      assert.deepEqual(yield* placeScratchSessions(UserId.make(owner)), []);
      yield* sql`update history_sessions set fork_of=${first} where session=${scratch}`;
      yield* sql`select purge_codex_session(${owner},${scratch})`;
      assert.deepEqual(
        yield* sql`select fork_of as source from history_sessions where session=${scratch}`,
        [{ source: null }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
