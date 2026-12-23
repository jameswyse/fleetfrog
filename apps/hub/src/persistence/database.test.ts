import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { Migrations } from "./database.ts";
import { TestDatabase } from "./testDatabase.ts";

test(
  "a hub refuses a database that a newer version has migrated",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* Effect.scoped(Layer.build(Migrations));
      yield* sql`insert into effect_sql_migrations(migration_id,name) values(9999,'fromTheFuture')`;

      const refusal = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert.equal(refusal._tag, "InvalidHubSetup");
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a hub refuses a database that skipped a migration",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* Effect.scoped(Layer.build(Migrations));
      yield* sql`delete from effect_sql_migrations where name='taggedTitles'`;

      const refusal = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert(String(refusal).includes("0040_taggedTitles"));
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
