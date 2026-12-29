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
  "0151_problemDescriptions",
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
  "a repeat can add a description to a legacy problem without changing its long title",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = () =>
        sql`with ${problemsIn(sql, { owner, projectId })} select title,description,workaround,reports from problems`;

      assert.deepEqual(yield* read(), [
        { title, description: null, workaround: "Install it", reports: 1 },
      ]);
      yield* sql`insert into project_records
        (owner,project_id,command_id,series,replaces,recorded_by,kind,title,description)
        values (${owner},${projectId},gen_random_uuid(),${problem},${problem},gen_random_uuid(),'problem',${title},'The tool is missing')`;
      assert.deepEqual(yield* read(), [
        { title, description: "The tool is missing", workaround: "Install it", reports: 2 },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
