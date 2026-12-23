import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Predicate, Record, Schema } from "effect";
import { Migrator, SqlClient } from "effect/sql";

import { StartingPage } from "../dashboard/startingPage.ts";
import { HubConfig } from "../hubConfig.ts";
import { copyBeforeUpgrade, refuseNewerDatabase } from "../installation/upgrade.ts";
import { explain } from "../invalidHubSetup.ts";
import { databaseLogin, databaseUrl } from "./databaseLogin.ts";
import { databaseMigration, refuseSkippedMigrations } from "./migrationHistory.ts";
import { migrations } from "./migrations/migrations.ts";
import { logStorageFailure } from "./storageFailure.ts";

import type { SqlError } from "effect/sql";

export const migrate = Migrator.make({});

const loggedMigrations = Record.map(migrations, (migration, name) =>
  Effect.andThen(Effect.logInfo(`Updating the database: ${name}`), migration),
);

function isDiskFull(error: unknown): boolean {
  return (
    (Predicate.hasProperty(error, "code") && error.code === "53100") ||
    (Predicate.hasProperty(error, "cause") && isDiskFull(error.cause))
  );
}

const explainFullDisk = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    isDiskFull,
    explain(
      "PostgreSQL's disk is full, so the hub couldn't prepare its database. Free some space on the machine that runs PostgreSQL, then start the hub again.",
    ),
  );

export const Migrations = Layer.effectDiscard(
  Effect.gen(function* () {
    const isNew = (yield* databaseMigration) === null;

    if (isNew) {
      yield* Effect.logInfo("Creating the database");
    }

    yield* migrate({ loader: Migrator.fromRecord(isNew ? migrations : loggedMigrations) });
    yield* refuseSkippedMigrations;
  }).pipe(explainFullDisk),
);

const UpgradeBehindStartingPage = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Layer.build(StartingPage);
    yield* refuseNewerDatabase;
    yield* copyBeforeUpgrade;
    yield* Layer.build(Migrations);
  }).pipe(Effect.scoped),
).pipe(Layer.provide(NodeServices.layer));

export const maxMessageSize = 128 * 1024 * 1024;

const queryPlanning = { jit: "off", plan_cache_mode: "force_custom_plan" };
const stoppingWithTheHub = { client_connection_check_interval: "10s" };

const createSchemas = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const missing = yield* sql`
    select name from unnest(array['hub', 'runner']) as name
    where has_schema_privilege(to_regnamespace(name), 'create') is not true
  `;

  if (missing.length === 0) {
    return;
  }

  yield* sql.withTransaction(
    sql`create extension if not exists pg_trgm with schema public`.pipe(
      Effect.andThen(
        Effect.forEach(missing, ({ name }) => sql`create schema ${sql(String(name))}`),
      ),
    ),
  );
});

const unusableDatabase = explain(
  "The hub couldn't prepare its database. Check that the database in FLEETFROG_DATABASE_URL exists, and that the hub's user owns it and any schema named hub or runner in it.",
);

const explainFailures = <A, E, R>(effect: Effect.Effect<A, E | SqlError.SqlError, R>) =>
  Effect.catchReasons(effect, "SqlError", {
    ConnectionError: explain(
      "The hub couldn't connect to PostgreSQL. Check that it's running, and that FLEETFROG_DATABASE_URL has the right host, port and sslmode, as in postgresql://user@host:5432/database. Put the password in FLEETFROG_DATABASE_PASSWORD.",
    ),
    AuthenticationError: explain(
      "PostgreSQL refused the hub's user name or password. PostgreSQL keeps the password it was first started with, so changing it in a Compose file later doesn't change the database. Use the original password.",
    ),
    AuthorizationError: explain(
      "The hub's database user isn't allowed to create FleetFrog's tables. Make it the owner of the database.",
    ),
    SqlSyntaxError: unusableDatabase,
    UnknownError: unusableDatabase,
  });

const connected = Layer.effectDiscard(SqlClient.SqlClient.use((sql) => sql`select 1`));

export const HubConnection = Layer.unwrap(
  databaseLogin.pipe(
    Effect.map((login) =>
      PgClient.layer({
        ...login,
        maxMessageSize,
        startupParameters: {
          ...queryPlanning,
          ...stoppingWithTheHub,
          search_path: "hub, public",
        },
        acquireTimeout: "5 seconds",
      }),
    ),
  ),
).pipe(
  (client) => Layer.provideMerge(connected, client),
  Layer.build,
  explainFailures,
  Layer.effectContext,
);

const hubClient = Layer.effectDiscard(createSchemas.pipe(explainFullDisk, explainFailures)).pipe(
  Layer.provideMerge(HubConnection),
);

export const DisposableClient = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* databaseUrl("FLEETFROG_TEST_DATABASE_URL");
    const schema = "sandbox_" + randomUUID().replaceAll("-", "");

    const client = PgClient.layer({
      url,
      startupParameters: { ...queryPlanning, search_path: `${schema}, public` },
      maxConnections: 4,
      maxMessageSize,
    });

    return Layer.effectDiscard(
      SqlClient.SqlClient.use((sql) =>
        Effect.acquireRelease(sql`create schema ${sql(schema)}`, () =>
          sql`drop schema ${sql(schema)} cascade`.pipe(Effect.catch(logStorageFailure)),
        ),
      ),
    ).pipe(Layer.provideMerge(client));
  }),
);

export const Database = UpgradeBehindStartingPage.pipe(
  Layer.provideMerge(
    Layer.unwrap(HubConfig.useSync(({ demo }) => (demo ? DisposableClient : hubClient))),
  ),
);

export function JsonColumn<S extends Schema.Top>(schema: S) {
  return Schema.fromJsonString(Schema.toCodecJson(schema));
}
