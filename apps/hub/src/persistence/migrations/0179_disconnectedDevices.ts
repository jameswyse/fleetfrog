import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const disconnectedDevices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table disconnected_devices (
    token_hash text primary key,
    expires_at text not null
  )`;
});
