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

const upgrade = upgradedTestDatabase(
  "0147_projectActions",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},'{}')`;
    yield* sql`insert into project_records
      (owner,project_id,command_id,record_id,series,kind,title,workaround)
      values (${owner},${projectId},gen_random_uuid(),${problem},${problem},'problem','Missing tool','Install it')`;
    yield* sql`insert into project_records
      (owner,project_id,command_id,series,replaces,recorded_by,kind,title,workaround)
      values (${owner},${projectId},gen_random_uuid(),${problem},${problem},gen_random_uuid(),'problem','Missing tool','Install it'),
        (${owner},${projectId},gen_random_uuid(),${problem},${problem},null,'problem','Tool missing','Install it')`;
  }),
);

test(
  "earlier agent reports and owner edits retain their counts after the upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into project_records
        (owner,project_id,command_id,series,replaces,recorded_by,kind,title,problem_edit)
        values (${owner},${projectId},gen_random_uuid(),${problem},${problem},gen_random_uuid(),'problem','Tool unavailable',true)`;
      assert.deepEqual(yield* sql`select text from client_saves where owner=${owner}`, [
        { text: "Install it" },
      ]);
      assert.deepEqual(
        yield* sql`with ${problemsIn(sql, { owner, projectId })} select problem,title,workaround,reports from problems`,
        [{ problem, title: "Tool unavailable", workaround: null, reports: 2 }],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
