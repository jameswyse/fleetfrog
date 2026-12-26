import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sentFromThread } from "../../history/apps/testT3Prompts.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const parent = randomUUID();
const child = randomUUID();
const message = "Inspect the greenhouse irrigation system and report which pipes leak overnight.";

const upgrade = upgradedTestDatabase(
  "0106_threadMessages",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,read_events,started_at,active_at)
      values (${owner},${parent},'shed',3,3,3,'2026-01-01','2026-01-03'),
        (${owner},${child},'barn',1,1,1,'2026-01-02','2026-01-02')`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
      values (${owner},${parent},0,'usage',null,false,'{"at":"2026-01-01T00:01:00Z"}'),
        (${owner},${parent},1,'call',${JSON.stringify({ task: message })},false,
          '{"at":"2026-01-01T00:02:00Z","name":"delegate_task","call":"plan"}'),
        (${owner},${parent},2,'result','{"taskId":"helper"}',false,'{"call":"plan"}'),
        (${owner},${child},0,'user',${sentFromThread("garden", message)},true,'{}')`;
  }),
);

test(
  "the describer links existing sessions after upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* (yield* SessionDescriber).describeUnread;

      assert.deepEqual(yield* sql`select started_by from history_sessions where session=${child}`, [
        { started_by: parent },
      ]);
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
