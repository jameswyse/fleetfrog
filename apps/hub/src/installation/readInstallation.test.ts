import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { readInstallation } from "./readInstallation.ts";

test(
  "a hub was installed when its first migration ran, however many updates came later",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const installedAt = DateTime.makeUnsafe("2026-03-12T02:00:00Z");

      yield* sql`update effect_sql_migrations set created_at = ${DateTime.toDate(installedAt)}
        where migration_id = (select min(migration_id) from effect_sql_migrations)`;

      const read = yield* readInstallation;

      assert.match(yield* read, { installedAt, people: 0 });
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
