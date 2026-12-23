import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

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
  "0036_recordedVersions",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved)
      values (${owner},${projectId},${JSON.stringify(project)})`;
    yield* sql`insert into project_records(owner,project_id,command_id,series,kind,title)
      values (${owner},${projectId},gen_random_uuid(),gen_random_uuid(),'result','The lid fits')`;
  }),
);

test(
  "existing results survive the upgrade without a Library version",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select title,library_item,library_version from project_records`, [
        { title: "The lid fits", library_item: null, library_version: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
