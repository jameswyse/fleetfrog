import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SaveWriters } from "../../history/saveWriters.ts";
import { readItem } from "../../library/readLibrary.ts";
import { recordSource } from "../../projects/recordSource.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const otherOwner = UserId.make(randomUUID());
const projectId = randomUUID();
const session = randomUUID();
const title = "Lid revision seven fits the plug";
const item = randomUUID();
const save = randomUUID();
const drawing = "Drawing of the pump's lid";
const savedAt = "2026-09-01T10:00:00Z";

const upgrade = upgradedTestDatabase(
  "0046_saveWriters",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z'),
        (${otherOwner},'other@example.test','Other','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},'{}')`;
    yield* sql`insert into project_records
      (owner,project_id,command_id,series,recorded_by,kind,title,recorded_at)
      values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'problem',${title},${savedAt}),
        (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),null,'problem',${title},${savedAt})`;
    yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},${drawing},1)`;
    yield* sql`insert into library_versions
      (save_id,item_id,number,expected,request,kind,lead,saved_by,started_at,saved_at)
      values (${save},${item},1,0,'request','document',0,gen_random_uuid(),${savedAt},${savedAt})`;
    yield* sql`insert into library_files(save_id,position,path,size,sha256,received)
      values (${save},0,'lid.md',3,'abc',true)`;
    yield* sql`insert into library_versions
      (save_id,item_id,expected,request,new_title,kind,saved_by,token_hash,expires_at,started_at)
      values (gen_random_uuid(),${item},1,'later','Lid drawing','document',gen_random_uuid(),'hash',
        ${savedAt}::timestamptz+interval '1 day',${savedAt})`;
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine: "shed",
      source_tool: "claude-code",
      source_session: randomUUID(),
      events: 1,
      target: 1,
      read_events: 1,
      started_at: savedAt,
      active_at: savedAt,
    })}`;
    yield* sql`insert into history_events ${sql.insert({
      owner,
      session,
      ordinal: 0,
      kind: "call",
      body: JSON.stringify([{ title }, { title: drawing }]),
      details: JSON.stringify({ kind: "call", at: savedAt, call: "one", name: "record" }),
    })}`;
    yield* sql`insert into history_sessions(owner,session,events,target)
      values (${otherOwner},${session},1,1)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      select ${otherOwner},session,ordinal,kind,body,details from history_events where owner=${owner}`;
  }),
);

test(
  "records and files that clients saved before an upgrade are linked to their sessions after it",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* SaveWriters.use(({ findWriters }) => findWriters).pipe(
        Effect.provide(SaveWriters.layer),
      );
      const sql = yield* SqlClient.SqlClient;

      const caller = CurrentCaller.of({
        _tag: "Owner",
        role: "admin",
        owner,
        projects: Effect.succeed("all"),
        history: Effect.succeed("all"),
        write: Effect.void,
      });

      const records =
        yield* sql`select ${(yield* recordSource(caller)).source}->>'session' as session
        from project_records r order by sequence`;

      assert.deepEqual(records, [{ session }, { session: null }]);

      const { versions } = yield* readItem({ item }).pipe(
        Effect.provideService(CurrentCaller, caller),
      );

      assert.match(versions, [{ source: { session } }]);

      const other =
        yield* sql`select record_receipts from history_events where owner=${otherOwner}`;

      assert.deepEqual(other, [{ record_receipts: null }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
