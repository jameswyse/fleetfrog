import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Config, Deferred, Effect, Fiber, Layer, Redacted, References } from "effect";
import { SqlClient } from "effect/sql";

import { maxMessageSize, Migrations, withoutCompiling } from "./database.ts";

const url = Config.Redacted("FLEETFROG_TEST_DATABASE_URL");

export const migrateTemplate = (connection: string) =>
  Migrations.pipe(
    Layer.provide(
      PgClient.layer({ url: Redacted.make(connection), database: "fleetfrog_template" }),
    ),
    Layer.build,
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.runPromise,
  );

export const TestDatabase = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const database = "sandbox_" + randomUUID().replaceAll("-", "");
    yield* Effect.acquireRelease(
      sql`create database ${sql(database)} template fleetfrog_template`,
      () => sql`drop database ${sql(database)}`.pipe(Effect.orDie),
    );

    return PgClient.layer({
      url: yield* url,
      database,
      maxConnections: 4,
      maxMessageSize,
      startupParameters: withoutCompiling,
    });
  }),
).pipe(Layer.provide(PgClient.layerConfig({ url, maxConnections: Config.succeed(1) })));

export const overlapWrites = Effect.fnUntraced(function* <A, B, E, R, E2, R2>(
  first: Effect.Effect<A, E, R>,
  second: Effect.Effect<B, E2, R2>,
  beforeCommit: Effect.Effect<unknown, E, R> = Effect.void,
) {
  const sql = yield* SqlClient.SqlClient;
  const written = yield* Deferred.make<void>();
  const other = yield* Deferred.await(written).pipe(Effect.andThen(second), Effect.forkScoped);

  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const value = yield* first;
      yield* Deferred.succeed(written, undefined);
      yield* sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`.pipe(
        Effect.repeat({ until: (locks) => locks.length > 0 || other.pollUnsafe() !== undefined }),
      );

      yield* beforeCommit;

      return value;
    }),
  );

  return [result, yield* Fiber.join(other)] as const;
}, Effect.scoped);
