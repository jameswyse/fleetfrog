import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const starter = randomUUID();
const child = randomUUID();
const tail = "Inspect the orchard fence, count the broken posts and order replacements.";
const task = "Visit the shed first. /check " + tail;

const upgrade = upgradedTestDatabase(
  "0171_messageEndings",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,read_events,started_at,prompts,worked)
      values (${owner},${starter},'barn',2,2,2,'2026-01-01',0,300),
        (${owner},${child},'shed',1,1,1,'2026-01-02',1,200)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
      values (${owner},${starter},0,'call',${JSON.stringify({ task })},false,
          '{"at":"2026-01-01T00:02:00Z","name":"delegate_task","call":"plan"}'),
        (${owner},${starter},1,'result','{"taskId":"helper"}',false,'{"call":"plan"}'),
        (${owner},${child},0,'user',${tail},true,'{}')`;
    yield* sql`insert into history_thread_evidence(owner,session,ordinal,message,sent_at,call)
      values (${owner},${starter},0,'old hash','2026-01-01T00:02:00Z','plan')`;
  }),
);

test(
  "the background check links old requests without recounting work or waiting for an agent",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* (yield* SessionDescriber).describeUnread;
      assert.deepEqual(
        yield* sql`select started_by,listed_under,worked::integer,recheck_messages from history_sessions order by started_at`,
        [
          { started_by: null, listed_under: null, worked: 300, recheck_messages: false },
          { started_by: starter, listed_under: starter, worked: 200, recheck_messages: false },
        ],
      );
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
