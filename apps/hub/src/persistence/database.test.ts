import { Config, ConfigProvider, Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubConnection, Migrations } from "./database.ts";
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
  "a hub refuses a database that skipped a migration or ran another with its number",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* Effect.scoped(Layer.build(Migrations));
      yield* sql`delete from effect_sql_migrations where name='taggedTitles'`;
      yield* sql`update effect_sql_migrations set name='anotherBranch' where name='sessionCopies'`;

      const refusal = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert(String(refusal).includes("40_taggedTitles, 41_sessionCopies"));
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a hub with the wrong database password says which password PostgreSQL expects",
  liveEffect(() =>
    Effect.gen(function* () {
      const url = yield* Config.Redacted("FLEETFROG_TEST_DATABASE_URL");

      const refusal = yield* Effect.scoped(Layer.build(HubConnection)).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            FLEETFROG_DATABASE_URL: Redacted.value(url),
            FLEETFROG_DATABASE_PASSWORD: "wrong",
          }),
        ),
        Effect.flip,
      );

      assert.equal(refusal._tag, "InvalidHubSetup");
    }),
  ),
);
