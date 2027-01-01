import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { stateSteps } from "../../library/laterChanges.ts";
import { openTree } from "../../library/libraryTree.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const folder = randomUUID();
const change = randomUUID();

const upgrade = upgradedTestDatabase(
  "0190_libraryIcons",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into library_items(id,owner,is_folder,name,name_key)
      values (${folder},${owner},true,'Plans','plans')`;
    yield* sql`insert into library_changes(id,owner,kind,request)
      values (${change},${owner},'organize','')`;
    yield* sql`insert into library_change_steps(change_id,position,item_id,name,before,after)
      values (${change},0,${folder},'Plans','{"name":"Old"}','{"name":"Plans"}')`;
  }),
);

test(
  "the icon upgrade keeps folders and their history, with the default icon",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tree = yield* openTree(owner);
      assert.match(tree.items.get(folder), { name: "Plans", icon: null });

      const steps = yield* sql`select s.after from ${stateSteps(sql)} s`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))),
      );

      assert.deepEqual<unknown>(steps, [{ after: { name: "Plans" } }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
