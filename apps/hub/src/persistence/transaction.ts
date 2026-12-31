import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { traceDatabase } from "../hubTracing.ts";
import { rpcStorage } from "./storageFailure.ts";

export function transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)).pipe(
    traceDatabase,
    rpcStorage,
  );
}

export const snapshot = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  transaction(
    SqlClient.SqlClient.use((sql) => sql`set transaction isolation level repeatable read`).pipe(
      Effect.andThen(read),
    ),
  );
