import type { SqlClient } from "effect/sql";

export const isFinished = (sql: SqlClient.SqlClient, session: string) =>
  sql`(${sql(session)}.events=${sql(session)}.target or ${sql(session)}.ended_short)`;
