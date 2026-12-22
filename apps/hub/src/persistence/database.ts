import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Config, Effect, Layer, Schema } from "effect";
import { Migrator, SqlClient } from "effect/sql";

import { HubConfig } from "../hubConfig.ts";
import { migrations } from "./migrations/migrations.ts";
import { logStorageFailure } from "./storageFailure.ts";

export class InvalidHubSetup extends Schema.TaggedError<
  InvalidHubSetup,
  { readonly brand: unique symbol }
>()("InvalidHubSetup", {
  message: Schema.String,
}) {}

export const migrate = Migrator.make({});

export const Migrations = Layer.effectDiscard(migrate({ loader: Migrator.fromRecord(migrations) }));

export const databaseUrl = Config.Redacted("FLEETFROG_DATABASE_URL");

export const maxMessageSize = 128 * 1024 * 1024;

const withoutCompiling = { jit: "off" };

const hubClient = PgClient.layerConfig({
  url: databaseUrl,
  maxMessageSize: Config.succeed(maxMessageSize),
  startupParameters: Config.succeed(withoutCompiling),
  acquireTimeout: Config.succeed("5 seconds"),
}).pipe(
  Layer.tap((context) =>
    SqlClient.SqlClient.use((sql) => sql`select current_schema() as name`).pipe(
      Effect.provide(context),
      Effect.flatMap(([row]) =>
        row?.name === "hub"
          ? Effect.void
          : Effect.fail(
              new InvalidHubSetup({
                message: "Set the hub database role's search_path to hub, public.",
              }),
            ),
      ),
    ),
  ),
);

export const DisposableClient = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.Redacted("FLEETFROG_TEST_DATABASE_URL");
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

export const Database = Migrations.pipe(
  Layer.provideMerge(
    Layer.unwrap(HubConfig.useSync(({ demo }) => (demo ? DisposableClient : hubClient))),
  ),
);

export function JsonColumn<S extends Schema.Top>(schema: S) {
  return Schema.fromJsonString(Schema.toCodecJson(schema));
}
