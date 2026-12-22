import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { SearchTimeout } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { StorageError } from "../persistence/storageFailure.ts";

const snippetMargin = 80;

export function containsText(sql: SqlClient.SqlClient, text: string) {
  return sql`(e.kind not in ('session','context')
    and e.body ilike ${"%" + text.replace(/[\\%_]/g, "\\$&") + "%"})`;
}

export function matchedText(sql: SqlClient.SqlClient, text: string) {
  const start = sql`greatest(1,strpos(lower(translate(e.body,'İ','i')),lower(translate(${text},'İ','i'))))`;

  return {
    offset: sql`${start}-1`,
    snippet: sql`substring(e.body from greatest(1,${start}-${snippetMargin}::integer)
      for length(${text}::text)+${2 * snippetMargin}::integer)`,
  };
}

export const runSearch = Effect.fnUntraced(function* <A>(
  search: Effect.Effect<A, StorageError, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select set_config('statement_timeout','10s',true),
    set_config('plan_cache_mode','force_custom_plan',true)`;

  return yield* search.pipe(
    Effect.catchReason("SqlError", "StatementTimeoutError", () => new SearchTimeout()),
  );
});
