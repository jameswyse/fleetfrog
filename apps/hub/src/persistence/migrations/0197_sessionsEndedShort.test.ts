import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const short = SessionId.make(randomUUID());
const whole = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0197_sessionsEndedShort",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at) values
      (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,events,target) values
      (${owner},${short},3,4),(${owner},${whole},4,4)`;
  }),
);

test(
  "sessions collected before the upgrade are still waited for until an agent says otherwise",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.deepEqual(
        yield* sql`select session,events,target,ended_short from retained_history_sessions
          where owner=${owner} order by events`,
        [
          { session: short, events: 3, target: 4, ended_short: false },
          { session: whole, events: 4, target: 4, ended_short: false },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
