import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const projectId = randomUUID();

const upgrade = upgradedTestDatabase(
  "0039_projectProblems",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},'{}')`;
    yield* sql`insert into project_records(owner,project_id,command_id,series,kind,title,confirmed_at)
      values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),'result','The lid fits',now()),
        (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),'decision','Keep the blue lid',null)`;
  }),
);

test(
  "an upgraded project keeps its records and accepts problems, but no unknown kind",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const add = (kind: string) =>
        sql`insert into project_records(owner,project_id,command_id,series,kind,title,workaround)
          values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),${kind},'The build needs a retry','Run it twice')`;

      yield* add("problem");
      assert.equal((yield* Effect.flip(add("rumour")))._tag, "SqlError");
      assert.deepEqual(
        yield* sql`select kind,title,workaround,cost,confirmed_at is not null as confirmed
          from project_records order by sequence`,
        [
          { kind: "result", title: "The lid fits", workaround: null, cost: null, confirmed: true },
          {
            kind: "decision",
            title: "Keep the blue lid",
            workaround: null,
            cost: null,
            confirmed: false,
          },
          {
            kind: "problem",
            title: "The build needs a retry",
            workaround: "Run it twice",
            cost: null,
            confirmed: false,
          },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
