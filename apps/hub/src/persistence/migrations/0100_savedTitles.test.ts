import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = randomUUID();
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0100_savedTitles",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,machine,target,events,read_events,title)
      values (${owner},${session},${randomUUID()},3,3,3,'Plant the bulbs')`;
  }),
);

test(
  "a session from before the upgrade keeps its title and has no saved one",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      assert.deepEqual(yield* sql`select title,saved_title,read_events from history_sessions`, [
        { title: "Plant the bulbs", saved_title: null, read_events: 3 },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
