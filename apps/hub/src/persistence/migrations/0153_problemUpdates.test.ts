import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { problemsIn } from "../../projects/projectProblems.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const projectId = randomUUID();
const problem = randomUUID();
const title = "An old problem ".padEnd(240, "x");

const upgrade = upgradedTestDatabase(
  "0153_problemUpdates",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},'{}')`;
    yield* sql`insert into project_records
      (owner,project_id,command_id,record_id,series,kind,title,workaround)
      values (${owner},${projectId},gen_random_uuid(),${problem},${problem},'problem',${title},'Install it')`;
  }),
);

test(
  "an update on a pre-upgrade problem preserves its reports and original details",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into project_records
        (owner,project_id,command_id,series,replaces,kind,title)
        values (${owner},${projectId},gen_random_uuid(),${problem},${problem},'update','Check #41')`;
      assert.deepEqual(
        yield* sql`with ${problemsIn(sql, { owner, projectId })}
        select title,workaround,reports from problems`,
        [{ title, workaround: "Install it", reports: 1 }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
