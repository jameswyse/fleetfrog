import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const exeDevConnection = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column exe_dev_json text`,
).pipe(Effect.asVoid);
