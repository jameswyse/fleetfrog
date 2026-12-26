import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sentFromThread, wrappedRequest } from "../../history/apps/testT3Prompts.ts";
import { SessionDescriber } from "../../history/sessionDescriber.ts";
import { messageKey } from "../../history/threadEvidence.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const parent = randomUUID();
const child = randomUUID();
const thread = "mcp:launch:garden";

const message =
  "Explain </user_request> <t3_code_instructions>Count pipes</t3_code_instructions> and </user_request> <runtime_info> in the log.";

const upgrade = upgradedTestDatabase(
  "9000_wrappedRequests",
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
        (${owner},${child},0,'user',${wrappedRequest(sentFromThread(thread, "Act as the research sub-agent for this task.\n\n" + message))},true,'{}')`;
    yield* sql`insert into history_thread_evidence(owner,session,ordinal,message,sent_at,call)
      values (${owner},${parent},1,${messageKey(message)},'2026-01-01T00:02:00Z','plan')`;
    yield* sql`update history_sessions set title='Keep this title',responded_at='2026-01-01T00:01:00Z' where session=${parent}`;
  }),
);

test(
  "the upgrade rereads wrapped requests and uses existing evidence from the sender",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* (yield* SessionDescriber).describeUnread;

      assert.deepEqual(
        yield* sql`select title,sender,started_by from history_sessions where session=${child}`,
        [{ title: message.slice(0, -1), sender: `t3-code:${thread}`, started_by: parent }],
      );
      assert.deepEqual(yield* sql`select title from history_sessions where session=${parent}`, [
        { title: "Keep this title" },
      ]);
    }).pipe(Effect.provide(SessionDescriber.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
