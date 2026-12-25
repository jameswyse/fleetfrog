import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readItems } from "../../library/readLibrary.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const item = randomUUID();
const save = randomUUID();
const savedAt = "2026-09-01T10:00:00Z";

const upgrade = upgradedTestDatabase(
  "0079_libraryVisibleText",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},'Pond',1)`;
    yield* sql`insert into library_versions
      (save_id,item_id,number,expected,request,new_title,kind,lead,saved_by,started_at,saved_at)
      values (${save},${item},1,0,'request','Pond','document',0,gen_random_uuid(),${savedAt},${savedAt})`;
    yield* sql`insert into library_files(save_id,position,path,size,sha256,received,body) values
      (${save},0,'Pond.HTML',3,'abc',true,'<style>.reeds{}</style><h1>Water <i>lilies</i></h1>'),
      (${save},1,'notes.md',3,'abc',true,'Use <reeds> here'),
      (${save},2,'photo.html',3,'abc',true,null)`;
  }),
);

test(
  "pages saved before an upgrade are searched by the text people see",
  liveEffect(() =>
    Effect.gen(function* () {
      const find = (text: string) =>
        readItems({ text, sort: { by: "saved", descending: true } }).pipe(
          Effect.map(({ items }) => items.map(({ match }) => match)),
        );

      assert.deepEqual(yield* find("water lilies"), [
        { version: 1, path: "Pond.HTML", line: "Water lilies" },
      ]);
      assert.deepEqual(yield* find("reeds"), [
        { version: 1, path: "notes.md", line: "Use <reeds> here" },
      ]);
      assert.deepEqual(yield* find("reeds{"), []);
    }).pipe(
      Effect.provideService(
        CurrentCaller,
        CurrentCaller.of({
          _tag: "Owner",
          role: "admin",
          owner,
          projects: Effect.succeed("all"),
          history: Effect.succeed("all"),
          write: Effect.void,
        }),
      ),
      Effect.provide(upgrade),
    ),
  ),
);
