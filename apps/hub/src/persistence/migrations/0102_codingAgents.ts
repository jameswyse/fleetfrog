import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const codingAgents = SqlClient.SqlClient.use(
  (sql) => sql`alter table machines add column coding_agents_json text`,
).pipe(Effect.asVoid);
