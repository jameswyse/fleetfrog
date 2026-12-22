import { Array, Deferred, Effect, Fiber, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { runSearch } from "./searchText.ts";

const decodeWorkers = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ workers: Schema.String })]),
);

test(
  "at most two searches at a time use the database's shared memory",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const workersDuring = <A, E>(rest: Effect.Effect<A, E>) =>
        sql.withTransaction(
          runSearch(
            sql`select current_setting('max_parallel_workers_per_gather') as workers`.pipe(
              Effect.flatMap(decodeWorkers),
              Effect.orDie,
              Effect.tap(() => rest.pipe(Effect.orDie)),
              Effect.map(([{ workers }]) => workers),
            ),
          ),
        );

      const finish = yield* Deferred.make<void>();

      const searching = yield* Effect.forEach(Array.range(1, 2), () =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();

          const search = yield* workersDuring(
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finish))),
          ).pipe(Effect.forkScoped);

          yield* Deferred.await(started);

          return search;
        }),
      );

      assert.equal(yield* workersDuring(Effect.void), "0");
      yield* Deferred.succeed(finish, undefined);
      assert.deepEqual(yield* Fiber.joinAll(searching), ["4", "4"]);
      assert.equal(yield* workersDuring(Effect.void), "4");
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
