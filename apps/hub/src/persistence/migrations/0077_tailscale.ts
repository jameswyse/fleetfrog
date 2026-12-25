import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const tailscale = SqlClient.SqlClient.use((sql) =>
  Effect.all([
    sql`alter table settings add column tailscale_json text`,
    sql`alter table machines add column tailscale_node_id text`,
  ]),
).pipe(Effect.asVoid);
