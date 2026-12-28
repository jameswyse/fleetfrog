import { Effect, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";

const InstallationRow = Schema.Struct({
  installedAt: Schema.DateTimeUtcFromDate,
  postgresVersion: Schema.String,
  databaseBytes: Count,
  people: Count,
});

export const readInstallation = Effect.map(SqlClient.SqlClient, (sql) =>
  SqlSchema.findOne({
    Request: Schema.Void,
    Result: InstallationRow,
    execute: () => sql`select
      (select min(created_at) from effect_sql_migrations) as "installedAt",
      split_part(current_setting('server_version'), ' ', 1) as "postgresVersion",
      pg_database_size(current_database())::float8 as "databaseBytes",
      (select count(*)::integer from users) as people`,
  })(undefined).pipe(Effect.catchTag("NoSuchElementError", Effect.die)),
);
