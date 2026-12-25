import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const flyConnection = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column fly_json text`,
).pipe(Effect.asVoid);
