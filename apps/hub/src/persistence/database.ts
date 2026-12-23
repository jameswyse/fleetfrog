import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Config, Effect, Layer, Option, Record, Runtime, Schema } from "effect";
import { Migrator, SqlClient } from "effect/sql";

import { StartingPage } from "../dashboard/startingPage.ts";
import { HubConfig } from "../hubConfig.ts";
import { migrations } from "./migrations/migrations.ts";
import { logStorageFailure } from "./storageFailure.ts";

import type { SqlError } from "effect/sql";

export class InvalidHubSetup extends Schema.TaggedError<
  InvalidHubSetup,
  { readonly brand: unique symbol }
>()("InvalidHubSetup", {
  message: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
}

export const migrate = Migrator.make({});

const loader = Migrator.fromRecord(
  Record.map(migrations, (migration, name) =>
    Effect.andThen(Effect.logInfo(`Updating the database: ${name}`), migration),
  ),
);

const refuseMismatchedDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const known = yield* loader;
  const newestKnown = Math.max(...known.map(([id]) => id));
  const recorded = yield* sql`select migration_id as id, name from effect_sql_migrations`;

  if (recorded.some(({ id }) => Number(id) > newestKnown)) {
    return yield* new InvalidHubSetup({
      message:
        "A newer version of FleetFrog has used this database, and this version can't read it. Start the hub image you used before or a newer one. To return to this version, restore a backup made before the upgrade.",
    });
  }

  const ran = new Set(recorded.map(({ id, name }) => [id, name].join("_")));
  const skipped = known.map(([id, name]) => [id, name].join("_")).filter((name) => !ran.has(name));

  if (skipped.length > 0) {
    return yield* new InvalidHubSetup({
      message: `This database skipped ${skipped.join(", ")}, because another migration with the same or a higher number had already run. Renumber what it skipped to come after the newest migration, then start the hub again.`,
    });
  }

  return undefined;
});

export const Migrations = Layer.effectDiscard(
  migrate({ loader }).pipe(Effect.andThen(refuseMismatchedDatabase)),
);

const MigrationsBehindStartingPage = Layer.effectDiscard(
  Effect.scoped(Effect.andThen(Layer.build(StartingPage), Layer.build(Migrations))),
);

const explain = (message: string) => () => Effect.fail(new InvalidHubSetup({ message }));

const databaseUrl = (variable: string) =>
  Config.Redacted(variable).pipe(
    Config.option,
    Effect.flatMap(
      Option.match({
        onNone: explain(`FleetFrog keeps its data in PostgreSQL, but ${variable} isn't set.
If this hub ran version 0.x until now, its image updated itself to a version that can't read the old data. Nothing was changed. Set the image to ghcr.io/jameswyse/fleetfrog-hub:0.11 to keep using it.
To install this version, follow https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md`),
        onSome: Effect.succeed,
      }),
    ),
  );

export const maxMessageSize = 128 * 1024 * 1024;

const withoutCompiling = { jit: "off" };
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

export const databaseLogin = Effect.gen(function* () {
  const url = yield* databaseUrl("FLEETFROG_DATABASE_URL");
  const password = yield* Config.Redacted("FLEETFROG_DATABASE_PASSWORD").pipe(Config.option);

  return { url, password: Option.getOrUndefined(password) };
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
          ...withoutCompiling,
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

const hubClient = Layer.effectDiscard(createSchemas.pipe(explainFailures)).pipe(
  Layer.provideMerge(HubConnection),
);

export const DisposableClient = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* databaseUrl("FLEETFROG_TEST_DATABASE_URL");
    const schema = "sandbox_" + randomUUID().replaceAll("-", "");

    const client = PgClient.layer({
      url,
      startupParameters: { ...withoutCompiling, search_path: `${schema}, public` },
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

export const Database = MigrationsBehindStartingPage.pipe(
  Layer.provideMerge(
    Layer.unwrap(HubConfig.useSync(({ demo }) => (demo ? DisposableClient : hubClient))),
  ),
);

export function JsonColumn<S extends Schema.Top>(schema: S) {
  return Schema.fromJsonString(Schema.toCodecJson(schema));
}
