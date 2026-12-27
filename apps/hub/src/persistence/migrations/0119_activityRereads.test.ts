import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedFailures } from "../../history/activity/callFailures.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const session = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0119_activityRereads",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,events,target,activity_reader,activity_rows,activity_events)
      values (${owner},${session},5,5,1,1,5)`;
    yield* sql`insert into history_activity(owner,session,event,reader,source,kind,key,details)
      values (${owner},${session},1,1,'log','tool','pump','{"outcome":"timed-out"}')`;
  }),
);

test(
  "the upgrade keeps recorded outcomes and a purge forgets earlier coverage",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const pump = { session, call: "pump", result: 2 };
      const valve = { session, call: "valve", result: 4 };
      const outcomes = yield* recordedFailures(owner, [pump, valve]);
      assert.match(outcomes.failureOf(pump, null), { outcome: "timed-out", recorded: true });
      assert(outcomes.isKnown(valve));
      assert.deepEqual(yield* sql`select awaiting_reread as waiting from history_activity`, [
        { waiting: false },
      ]);

      yield* sql`update history_sessions set previous_activity_events=5,activity_events=1`;
      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.deepEqual(
        yield* sql`select previous_activity_events as covered from history_sessions`,
        [{ covered: 0 }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
