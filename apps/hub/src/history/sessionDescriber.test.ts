import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { nextOwnerToDescribe } from "./sessionDescriber.ts";

test(
  "owners with sessions to describe take turns, so one's backlog doesn't hold up another's",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const importing = UserId.make("00000000-0000-4000-8000-00000000000a");
      const rechecking = UserId.make("00000000-0000-4000-8000-00000000000b");
      const idle = UserId.make("00000000-0000-4000-8000-00000000000c");

      for (const [owner, name] of [
        [importing, "importing"],
        [rechecking, "rechecking"],
        [idle, "idle"],
      ] as const) {
        yield* sql`insert into users(id,email,display_name,role,created_at)
          values (${owner},${`${name}@example.test`},${name},'user','2026-01-01T00:00:00Z')`;
      }

      yield* sql`insert into history_sessions(owner,session,events,read_events)
        select ${importing},gen_random_uuid(),3,0 from generate_series(1,60)`;
      yield* sql`insert into history_sessions(owner,session,events,read_events,recheck_messages)
        values (${rechecking},${randomUUID()},3,3,true),(${idle},${randomUUID()},3,3,false)`;

      assert.equal(yield* nextOwnerToDescribe(sql, ""), importing);
      assert.equal(yield* nextOwnerToDescribe(sql, importing), rechecking);
      assert.equal(yield* nextOwnerToDescribe(sql, rechecking), importing);

      yield* sql`delete from history_sessions where owner=${rechecking}`;
      assert.equal(yield* nextOwnerToDescribe(sql, importing), importing);

      yield* sql`update history_sessions set read_events=events`;
      assert.equal(yield* nextOwnerToDescribe(sql, importing), undefined);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
