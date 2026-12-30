import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readItem } from "../../library/readLibrary.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const machine = randomUUID();
const client = randomUUID();
const item = randomUUID();
const save = randomUUID();

const upgrade = upgradedTestDatabase(
  "0166_saveOrigins",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const [id, hostname] of [
      [machine, "desk.local"],
      [randomUUID(), "lab"],
      [randomUUID(), "lab.local"],
    ] as const) {
      yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${id},${id},${JSON.stringify({ hostname })},'[]','2026-01-01T00:00:00.000Z')`;
    }

    yield* sql`insert into project_grants(owner,id,access,label,resource,signed_in_through,signed_in_at)
    values (${owner},${client},'edit','FleetFrog CLI on desk','test','127.0.0.1:3100','2026-01-02'),
      (${owner},${randomUUID()},'edit','FleetFrog CLI on lab','test','127.0.0.1','2026-01-02'),
      (${owner},${randomUUID()},'edit','FleetFrog CLI on desk','test','example.test','2026-01-02'),
      (${owner},${randomUUID()},'edit','FleetFrog CLI on desk','test','127.0.0.1','2025-01-02')`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},'plans','{}')`;
    yield* sql`insert into project_records(owner,project_id,command_id,series,recorded_by,kind,title)
      values(${owner},'plans',gen_random_uuid(),gen_random_uuid(),${client},'problem','The lid warps')`;
    yield* sql`insert into library_items(owner,id,title,last_version) values (${owner},${item},'Plan',1)`;
    yield* sql`insert into library_versions(save_id,item_id,number,expected,request,kind,lead,saved_at,saved_by)
    values(${save},${item},1,0,'','document',0,now(),${client})`;
    yield* sql`insert into library_files(save_id,position,path,size,sha256,received)
      values (${save},0,'plan.md',3,'abc',true)`;
    yield* sql`insert into library_archives(item_id,archived_by) values(${item},${client})`;
  }),
);

test(
  "only a unique CLI hostname paired at sign-in fills in old saves and archives",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select id,cli_machine from project_grants where cli_machine is not null`,
        [{ id: client, cli_machine: machine }],
      );
      const origin = { app: "FleetFrog CLI", machine };
      assert.deepEqual(yield* sql`select reported_origin from project_records`, [
        { reported_origin: origin },
      ]);
      yield* sql`update machines set custom_name='Workshop' where id=${machine}`;

      const caller = CurrentCaller.of({
        _tag: "Owner",
        role: "admin",
        owner,
        projects: Effect.succeed("all"),
        history: Effect.succeed("all"),
        write: Effect.void,
      });

      const found = yield* readItem({ item }).pipe(Effect.provideService(CurrentCaller, caller));
      const reportedOrigin = { ...origin, machineName: "Workshop" };
      assert.match(found, {
        versions: [{ source: null, reportedOrigin }],
        archived: { source: null, reportedOrigin },
      });
    }).pipe(Effect.provide(upgrade)),
  ),
);
