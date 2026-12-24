import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const githubConnection = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column github_json text`,
).pipe(Effect.asVoid);
