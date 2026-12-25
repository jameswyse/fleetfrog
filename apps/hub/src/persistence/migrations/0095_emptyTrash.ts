import { SqlClient } from "effect/sql";

export const emptyTrash = SqlClient.SqlClient.use(
  (sql) => sql`update settings
    set automation_json = (automation_json::jsonb || '{"emptyTrashDays":null}'::jsonb)::text
    where automation_json is not null`,
);
