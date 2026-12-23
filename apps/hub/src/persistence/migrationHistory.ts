import { Effect } from "effect";
import { Migrator, SqlClient } from "effect/sql";

import { InvalidHubSetup } from "../invalidHubSetup.ts";
import { migrations } from "./migrations/migrations.ts";

const knownMigrations = Migrator.fromRecord(migrations);

export const newestMigration = Effect.map(knownMigrations, (known) =>
  Math.max(...known.map(([id]) => id)),
);

export const databaseMigration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [table] = yield* sql`select to_regclass('effect_sql_migrations') is not null as created`;

  if (!table?.created) {
    return null;
  }

  const [newest] = yield* sql`select max(migration_id) as id from effect_sql_migrations`;

  return newest?.id ? Number(newest.id) : null;
});

export const refuseSkippedMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const recorded = yield* sql`select migration_id as id, name from effect_sql_migrations`;
  const ran = new Set(recorded.map(({ id, name }) => [id, name].join("_")));

  const skipped = (yield* knownMigrations)
    .map(([id, name]) => [id, name].join("_"))
    .filter((name) => !ran.has(name));

  if (skipped.length > 0) {
    return yield* new InvalidHubSetup({
      message: `This database skipped ${skipped.join(", ")}, because another migration with the same or a higher number had already run. Renumber what it skipped to come after the newest migration, then start the hub again.`,
    });
  }

  return undefined;
});
