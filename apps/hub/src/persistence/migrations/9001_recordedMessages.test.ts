import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const recordId = randomUUID();

const upgrade = upgradedTestDatabase(
  "9001_recordedMessages",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into projects(owner,project_id,saved) values (${owner},'orchard','{}')`;
    yield* sql`insert into project_records(owner,project_id,command_id,record_id,series,kind,title)
      values (${owner},'orchard',${randomUUID()},${recordId},${randomUUID()},'decision','Keep the blue lid')`;
  }),
);

test(
  "a decision from before the upgrade keeps its title and names no message",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.match(yield* sql`select * from project_records`, [
        { record_id: recordId, title: "Keep the blue lid", source_session: null },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
