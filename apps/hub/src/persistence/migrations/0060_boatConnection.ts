import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const boatConnection = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column boat_json text`,
).pipe(Effect.asVoid);
