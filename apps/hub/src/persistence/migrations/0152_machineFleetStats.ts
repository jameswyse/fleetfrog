import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineFleetStats = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column include_in_fleet_stats boolean not null default true`;
});
