import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sandboxesPlace = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings
    add column sandboxes_before text references machine_groups (id) on delete set null`,
).pipe(Effect.asVoid);
