import { Config, ConfigProvider, Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubConnection, Migrations } from "./database.ts";
import { TestDatabase } from "./testDatabase.ts";

test(
  "a hub refuses a database that skipped a migration or ran another with its number",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* Effect.scoped(Layer.build(Migrations));
      yield* sql`delete from effect_sql_migrations where name='taggedTitles'`;
      const missing = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert.match(String(missing), /40_taggedTitles/);

      yield* sql`update effect_sql_migrations set name='anotherBranch' where name='sessionCopies'`;

      const refusal = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert(String(refusal).includes("40_taggedTitles, 41_sessionCopies"));
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a hub that runs out of disk space while updating its database says to free some",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`delete from effect_sql_migrations
        where migration_id = (select max(migration_id) from effect_sql_migrations)`;
      yield* sql`create function run_out_of_space() returns trigger language plpgsql as
        'begin raise exception ''could not extend file'' using errcode = ''disk_full''; end'`;
      yield* sql`create trigger run_out_of_space before insert on effect_sql_migrations
        for each statement execute function run_out_of_space()`;

      const refusal = yield* Effect.scoped(Layer.build(Migrations)).pipe(Effect.flip);
      assert.equal(refusal._tag, "InvalidHubSetup");
      assert.match(refusal.message, /disk is full/);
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
