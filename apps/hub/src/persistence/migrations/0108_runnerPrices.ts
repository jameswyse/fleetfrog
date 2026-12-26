import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const runnerPrices = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column runner_prices_json text`,
).pipe(Effect.asVoid);
