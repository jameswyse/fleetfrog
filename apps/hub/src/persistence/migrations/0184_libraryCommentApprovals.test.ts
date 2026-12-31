import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const grant = randomUUID();
const session = randomUUID();
const save = randomUUID();
const item = randomUUID();
const receipt = { status: "SavedToLibrary", item, save };

const before = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
  yield* sql`insert into project_grants(id,owner,token_hash,access,label,fleet_actions)
    values (${grant},${owner},${randomUUID()},'edit','Executor',false)`;
  yield* sql`insert into library_changes(id,owner,kind,request,saved_by,item_id)
    values (${save},${owner},'save','test',${grant},${item})`;
  yield* sql`insert into history_sessions(owner,session,events,target) values (${owner},${session},1,1)`;
  yield* sql`insert into history_events(owner,session,ordinal,kind,details,body,record_receipts)
    values (${owner},${session},0,'result','{}',${JSON.stringify({ text: JSON.stringify(receipt) })},array['old'])`;
});

test(
  "the upgrade keeps sign-in names and finds escaped receipts without dropping other receipts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`delete from project_grants where id=${grant}`;

      assert.deepEqual(yield* sql`select client_label from library_changes where id=${save}`, [
        { client_label: "Executor" },
      ]);
      assert.deepEqual(
        yield* sql`select unnest(record_receipts) as key from history_events where session=${session} order by key`,
        [{ key: `library:${item}:${save}` }, { key: "old" }],
      );
    }).pipe(Effect.provide(upgradedTestDatabase("0184_libraryCommentApprovals", before))),
  ),
);
