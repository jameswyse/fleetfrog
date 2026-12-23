import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { rpcStorage } from "./storageFailure.ts";

export function transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)).pipe(
    Effect.withTracerEnabled(false),
    rpcStorage,
  );
}
