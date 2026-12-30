import { SqlClient } from "effect/sql";

import { traceDatabase } from "../hubTracing.ts";
import { rpcStorage } from "./storageFailure.ts";

import type { Effect } from "effect";

export function transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)).pipe(
    traceDatabase,
    rpcStorage,
  );
}
