import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const project = randomUUID();
const problem = randomUUID();
const item = randomUUID();

const upgrade = upgradedTestDatabase(
  "0112_problemReportNames",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${project},'{}')`;
    yield* sql`insert into project_records
      (owner,project_id,command_id,series,replaces,recorded_by,kind,title,writer_searched)
      values (${owner},${project},gen_random_uuid(),${problem},${problem},gen_random_uuid(),'problem','Missing tool',true)`;
    yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},'Report',1)`;
    yield* sql`insert into library_archives(item_id,archived_by,writer_searched)
      values (${item},gen_random_uuid(),true)`;
  }),
);

test(
  "earlier repeats and archives are searched again and both problem tool names match",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select text, 'report-problem' ~* required_pattern as earlier,
          'problems-report' ~* required_pattern as tool,
          'fleetfrog problems report' ~* required_pattern as command,
          'problems-list' ~* required_pattern as listing from client_saves where text=${problem}`,
        [{ text: problem, earlier: true, tool: true, command: true, listing: false }],
      );
      assert.deepEqual(
        yield* sql`select text from client_saves where not writer_searched order by text`,
        [problem, item].toSorted().map((text) => ({ text })),
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
