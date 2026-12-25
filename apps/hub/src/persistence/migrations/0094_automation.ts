import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const automation = SqlClient.SqlClient.use((sql) =>
  Effect.gen(function* () {
    yield* sql`alter table settings add column automation_json text`;
    yield* sql`alter table machines add column agent_update_json text`;
  }),
);
