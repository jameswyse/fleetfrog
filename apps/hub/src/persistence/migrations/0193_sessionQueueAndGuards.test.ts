import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { catchUpSessions } from "../../history/catchUpSessions.ts";
import { openTree } from "../../library/libraryTree.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const guest = UserId.make(randomUUID());
const folder = randomUUID();
const file = randomUUID();
const older = SessionId.make(randomUUID());
const newer = SessionId.make(randomUUID());
const neverActive = SessionId.make(randomUUID());
const counted = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0193_sessionQueueAndGuards",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at) values
      (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z'),
      (${guest},'guest@example.test','Guest','user','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into library_items(id,owner,parent_id,is_folder,name,name_key) values
      (${folder},${owner},null,true,'Plans','plans'),
      (${file},${owner},${folder},false,'a.txt','a.txt')`;
    yield* sql`insert into history_sessions(owner,session,chain,counted_chain,active_at) values
      (${owner},${older},'a',null,'2026-01-01T00:00:00.000Z'),
      (${owner},${newer},'b','a','2026-01-02T00:00:00.000Z'),
      (${owner},${neverActive},'c',null,null),
      (${owner},${counted},'d','d','2026-01-03T00:00:00.000Z')`;
  }),
);

const refusedBy = (constraint: string) => ({
  reason: { _tag: "ConstraintError" as const, cause: { constraint } },
});

test(
  "a hub with users, folders and uncounted sessions upgrades and counts the newest session first",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tree = yield* openTree(owner);
      assert.match(tree.items.get(folder), { name: "Plans" });
      assert.deepEqual(yield* sql`select parent_id from library_items where id=${file}`, [
        { parent_id: folder },
      ]);

      const taken: (typeof SessionId.Type)[] = [];

      yield* catchUpSessions({
        isStale: (statement) => statement`counted_chain is distinct from chain`,
        catchUp: ({ session }) =>
          sql`update history_sessions set counted_chain=chain where session=${session}`.pipe(
            Effect.andThen(Effect.sync(() => taken.push(session))),
            Effect.as(null),
          ),
      });

      assert.deepEqual(taken, [newer, older, neverActive]);
    }).pipe(Effect.provide(upgrade)),
  ),
);

test(
  "deleting a folder's row is refused while something is inside it, and a whole account still goes",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.match(
        yield* Effect.flip(sql`delete from library_items where id=${folder}`),
        refusedBy("library_items_parent_id_fkey"),
      );

      yield* sql`delete from library_items where id in (${folder},${file})`;
      yield* sql`insert into library_items(id,owner,parent_id,is_folder,name,name_key) values
        (${folder},${owner},null,true,'Plans','plans'),
        (${file},${owner},${folder},false,'a.txt','a.txt')`;

      yield* sql`delete from users where id=${owner}`;
      assert.deepEqual(yield* sql`select 1 from library_items`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);

test(
  "a user can only be given a role the hub knows",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.match(
        yield* Effect.flip(sql`update users set role='owner' where id=${guest}`),
        refusedBy("users_role_check"),
      );

      yield* sql`update users set role='admin' where id=${guest}`;
    }).pipe(Effect.provide(upgrade)),
  ),
);
