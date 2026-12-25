import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const setPrices = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column prices_json text`,
).pipe(Effect.asVoid);
