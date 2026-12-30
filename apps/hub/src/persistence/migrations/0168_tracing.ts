import { SqlClient } from "effect/sql";

export const tracing = SqlClient.SqlClient.use(
  (sql) => sql`alter table settings add column tracing_receiver_hash text`,
);
