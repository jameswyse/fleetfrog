import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { receiptSource } from "../history/receiptSources.ts";
import { writtenKey } from "../history/saveWriters.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

export const recordReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`r.owner`,
  key: sql`r.project_id||':'||r.command_id||':'||r.record_id`,
  written: writtenKey(sql, sql`r.record_id`),
  at: sql`r.recorded_at`,
});

export const recordSource = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;

  return yield* receiptSource(caller, recordReceipt(sql));
});
