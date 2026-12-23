import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { SearchTimeout } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { StorageError } from "../persistence/storageFailure.ts";

const snippetMargin = 80;

export function containsText(sql: SqlClient.SqlClient, text: string, event = "e") {
  return sql`(${sql(event)}.kind not in ('session','context')
    and ${sql(event)}.body ilike ${"%" + text.replace(/[\\%_]/g, "\\$&") + "%"})`;
}

export function matchedText(sql: SqlClient.SqlClient, text: string) {
  const start = sql`greatest(1,strpos(lower(translate(e.body,'İ','i')),lower(translate(${text},'İ','i'))))`;

  return {
    offset: sql`${start}-1`,
    snippet: sql`substring(e.body from greatest(1,${start}-${snippetMargin}::integer)
      for length(${text}::text)+${2 * snippetMargin}::integer)`,
  };
}

function takeWorkers(sql: SqlClient.SqlClient) {
  return sql`case
    when pg_try_advisory_xact_lock(hashtextextended('search workers 1',0)) then '4'
    when pg_try_advisory_xact_lock(hashtextextended('search workers 2',0)) then '4'
    else '0' end`;
}

export const runSearch = Effect.fnUntraced(function* <A>(
  search: Effect.Effect<A, StorageError, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select set_config('statement_timeout','10s',true),
    set_config('plan_cache_mode','force_custom_plan',true),
    set_config('work_mem','2MB',true),
    set_config('min_parallel_table_scan_size','0',true),
    set_config('parallel_setup_cost','0',true),
    set_config('parallel_tuple_cost','0',true),
    set_config('max_parallel_workers_per_gather',${takeWorkers(sql)},true)`;

  return yield* search.pipe(
    Effect.catchReason("SqlError", "StatementTimeoutError", () => new SearchTimeout()),
  );
});
