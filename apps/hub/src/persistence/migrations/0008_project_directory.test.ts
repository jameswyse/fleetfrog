import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readDirectory } from "../../projects/directory.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0008_project_directory",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
  }),
);

test(
  "existing accounts start without any group or icon overrides",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* readDirectory(owner, null), {
        revision: 0,
        groups: [],
        appearances: [],
      });
    }).pipe(Effect.provide(upgrade)),
  ),
);
