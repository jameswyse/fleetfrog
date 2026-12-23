import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { InstallationFailure } from "./installationFailure.ts";

export const requireStoppedHub = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const others = yield* sql`select 1 from pg_stat_activity
    where datname=current_database() and backend_type='client backend' and pid<>pg_backend_pid()`;

  if (others.length > 0) {
    return yield* new InstallationFailure({
      message:
        "Something is still connected to the database. Stop the hub with docker compose stop hub, then try again.",
    });
  }

  return undefined;
});
