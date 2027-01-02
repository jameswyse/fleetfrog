import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { clear, holding } from "./alertAnswer.ts";

import type { AlertAnswer } from "./alertAnswer.ts";

const SortingRules = Schema.Struct({
  builtWith: Schema.NullOr(Schema.String),
  current: Schema.NullOr(Schema.String),
});
type SortingRules = typeof SortingRules.Type;

const decodeSortingRules = Schema.decodeUnknownEffect(Schema.Tuple([SortingRules]));

export const readSortingRules = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [rules] = yield* sql`select datcollversion as "builtWith",
      pg_database_collation_actual_version(oid) as current
    from pg_database where datname=current_database()`.pipe(Effect.flatMap(decodeSortingRules));

  return rules;
});

export const rebuildGuide =
  "https://github.com/jameswyse/fleetfrog/blob/HEAD/docs/backups.md#rebuild-the-indexes-when-postgresqls-sorting-rules-change";

export function databaseAnswers({ builtWith, current }: SortingRules): ReadonlyArray<AlertAnswer> {
  const asked = { condition: "database-indexes-out-of-date", subject: "database" } as const;

  if (builtWith === null || current === null || builtWith === current) {
    return [clear(asked)];
  }

  return [
    holding(asked, {
      title: "The database's indexes are out of date",
      detail: `PostgreSQL's rules for sorting text changed from version ${builtWith} to ${current}, so the hub can miss or duplicate records until you rebuild the indexes`,
      fixPath: rebuildGuide,
      machineId: null,
    }),
  ];
}
