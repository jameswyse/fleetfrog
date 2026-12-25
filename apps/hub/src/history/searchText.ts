import { availableParallelism } from "node:os";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { SearchTimeout } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { Statement } from "effect/sql";

import type { StorageError } from "../persistence/storageFailure.ts";

export const snippetMargin = 80;
const longestStatement = "10s";
export const hasTrigram = /[\p{L}\p{N}]{3}|[^\p{L}\p{N}][\p{L}\p{N}]|[\p{L}\p{N}]{2}[^\p{L}\p{N}]/u;

export const phrasePattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

export function hasPhrase(sql: SqlClient.SqlClient, body: Statement.Fragment, text: string) {
  return sql`${body} collate pg_c_utf8 ilike ${phrasePattern(text)}`;
}

export function containsText(sql: SqlClient.SqlClient, text: string, event = "e") {
  return sql`(${sql(event)}.kind not in ('session','context')
    and ${hasPhrase(sql, sql`${sql(event)}.body`, text)})`;
}

export function inSessions(
  sql: SqlClient.SqlClient,
  sessions: readonly string[] | Statement.Fragment,
  text: string,
  event = "e",
) {
  return hasTrigram.test(text)
    ? sql`array[${sql(event)}.session] && ${sessions}::uuid[]`
    : sql`${sql(event)}.session=any(${sessions}::uuid[])`;
}

export function matchedText(
  sql: SqlClient.SqlClient,
  text: string | Statement.Fragment,
  searched = sql`e.body`,
) {
  const start = sql`greatest(1,strpos(
    lower(translate(${searched},'İ','i') collate pg_c_utf8),lower(translate(${text},'İ','i') collate pg_c_utf8)))`;

  return {
    offset: sql`${start}-1`,
    snippet: sql`substring(${searched} from greatest(1,${start}-${snippetMargin}::integer)
      for length(${text}::text)+${2 * snippetMargin}::integer)`,
  };
}

function takeWorkers(sql: SqlClient.SqlClient) {
  if (availableParallelism() === 1) {
    return sql`'0'`;
  }

  return sql`case
    when pg_try_advisory_xact_lock(hashtextextended('search workers 1',0)) then '4'
    when pg_try_advisory_xact_lock(hashtextextended('search workers 2',0)) then '4'
    else '0' end`;
}

function setWorkerCost(sql: SqlClient.SqlClient, cost: "0" | "1e9") {
  return sql`set_config('parallel_setup_cost',${cost},true)`;
}

export const withoutWorkers = Effect.fnUntraced(function* <A, E, R>(read: Effect.Effect<A, E, R>) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select ${setWorkerCost(sql, "1e9")}`;
  const found = yield* read;
  yield* sql`select ${setWorkerCost(sql, "0")}`;

  return found;
});

const rowPrice = { usual: "0.01", preferringWorkers: "0.1" };

export const preferringWorkers = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select set_config('cpu_tuple_cost',${rowPrice.preferringWorkers},true)`;
  const found = yield* read;
  yield* sql`select set_config('cpu_tuple_cost',${rowPrice.usual},true)`;

  return found;
});

function setPlanForValues(sql: SqlClient.SqlClient) {
  return sql`set_config('plan_cache_mode','force_custom_plan',true)`;
}

export const planForValues = SqlClient.SqlClient.use((sql) => sql`select ${setPlanForValues(sql)}`);

function setTimeLimit(sql: SqlClient.SqlClient, limit: string) {
  return sql`set_config('statement_timeout',${limit},true)`;
}

export const limitReads = Effect.fnUntraced(function* (millis: number) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select ${setTimeLimit(sql, `${millis}ms`)}`;
});

export const withLimitedReads = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const found = yield* read;
      yield* sql`select ${setTimeLimit(sql, longestStatement)}`;

      return found;
    }),
  );
});

export const runSearch = Effect.fnUntraced(function* <A>(
  search: Effect.Effect<A, StorageError, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select ${setTimeLimit(sql, longestStatement)},
    ${setPlanForValues(sql)},
    set_config('work_mem','2MB',true),
    set_config('min_parallel_table_scan_size','0',true),
    ${setWorkerCost(sql, "0")},
    set_config('parallel_tuple_cost','0',true),
    set_config('max_parallel_workers_per_gather',${takeWorkers(sql)},true)`;

  return yield* search.pipe(
    Effect.catchReason("SqlError", "StatementTimeoutError", () => new SearchTimeout()),
  );
});
