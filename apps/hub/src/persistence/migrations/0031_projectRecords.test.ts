import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { listProjects } from "../../projects/projectAccess.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const projectId = randomUUID();

const project = {
  projectId,
  name: "Workshop",
  revision: 1,
  links: [],
  references: [],
  retired: [],
};

const upgrade = upgradedTestDatabase(
  "0031_projectRecords",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved) values(${owner},${projectId},${JSON.stringify(project)})`;
  }),
);

test(
  "existing projects keep their content and can store decisions after upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* listProjects(owner), [project]);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into project_records(owner,project_id,command_id,series,kind,title)
    values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),'decision','Keep the blue lid')`;
      assert.match(yield* sql`select title,confirmed_at from project_records`, [
        { title: "Keep the blue lid", confirmed_at: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
