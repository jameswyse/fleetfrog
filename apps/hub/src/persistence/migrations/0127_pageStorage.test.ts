import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readPageStorage } from "../../library/savePageStorage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const item = randomUUID();

const upgrade = upgradedTestDatabase(
  "0127_pageStorage",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'reader@example.test','Reader','admin','2026-01-01')`;
    yield* sql`insert into library_items(id,owner,title,last_version) values (${item},${owner},'Pond',1)`;
  }),
);

test(
  "an existing item starts with empty page storage",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* readPageStorage(owner, item), { entries: [], revision: 0 });
    }).pipe(Effect.provide(upgrade)),
  ),
);
