import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const parent = randomUUID();
const child = randomUUID();

const notice =
  '[T3 Code: the agent in T3 thread "orchard" on linked environment "barn" sent this message, not the user. You are running on "Shed [west]", not on that environment.]';

const upgrade = upgradedTestDatabase(
  "0148_t3SenderNotices",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,read_events,started_at,active_at,responded_at)
      values (${owner},${parent},'barn',2,2,2,'2026-01-01','2026-01-03','2026-01-01'),
        (${owner},${child},'shed',1,1,1,'2026-01-02','2026-01-02',null)`;
    yield* sql`insert into history_threads(owner,session,thread,current)
      values (${owner},${parent},'t3-code:orchard',true)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
      values (${owner},${parent},0,'user',${"Explain this notice: " + notice},true,'{}'),
        (${owner},${parent},1,'user',${notice + "\n\nAny news?"},true,'{}'),
        (${owner},${child},0,'user',${notice + "\n\nDrain the pond"},true,'{}')`;
  }),
);

test(
  "the upgrade links a session started on another machine and leaves later notices alone",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.deepEqual(
        yield* sql`select session,read_events from history_sessions order by started_at`,
        [
          { session: parent, read_events: 2 },
          { session: child, read_events: 0 },
        ],
      );

      yield* SessionDescriber.use(({ describeUnread }) => describeUnread).pipe(
        Effect.provide(SessionDescriber.layer),
      );

      assert.deepEqual(
        yield* sql`select title,started_by,listed_under from history_sessions where session=${child}`,
        [{ title: "Drain the pond", started_by: parent, listed_under: parent }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
