import { Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";

import { DisposableClient, Migrations } from "./database.ts";

export const TestDatabase = Migrations.pipe(Layer.provideMerge(DisposableClient));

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
      yield* Effect.race(
        Fiber.await(other),
        sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`.pipe(
          Effect.repeat({ until: (locks) => locks.length > 0 }),
        ),
      );

      yield* beforeCommit;

      return value;
    }),
  );

  return [result, yield* Fiber.join(other)] as const;
}, Effect.scoped);
