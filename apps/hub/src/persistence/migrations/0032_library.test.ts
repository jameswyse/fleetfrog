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
  "0032_library",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved)
      values (${owner},${projectId},${JSON.stringify(project)})`;
    yield* sql`insert into settings(id,cleanup_json) values (1,'{"ignoredBranches":["main"]}')`;
  }),
);

test(
  "existing projects and settings survive the upgrade, and items can join those projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* listProjects(owner), [project]);
      assert.deepEqual(yield* sql`select cleanup_json,library_json from settings`, [
        { cleanup_json: '{"ignoredBranches":["main"]}', library_json: null },
      ]);
      yield* sql`insert into library_items(owner,project_id,title)
        values (${owner},${projectId},'Lid')`;
      yield* sql`delete from projects`;
      assert.deepEqual(yield* sql`select owner,project_id,title from library_items`, [
        { owner, project_id: null, title: "Lid" },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
