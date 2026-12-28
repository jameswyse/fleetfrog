import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const storageAllowance = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table users add column storage_allowance_bytes bigint
    check (storage_allowance_bytes between 0 and 9007199254740991)`;
});
