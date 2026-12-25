import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { receiptSource } from "../history/receiptSources.ts";
import { writtenKey } from "../history/saveWriters.ts";
import { readableBy } from "../history/visibleHistory.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

export const recordReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`r.owner`,
  key: sql`r.project_id||':'||r.command_id||':'||r.record_id`,
  written: writtenKey(sql, sql`r.record_id`),
  at: sql`r.recorded_at`,
});

export const recordSource = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;

  const receipt = yield* receiptSource(caller, recordReceipt(sql));

  const message = yield* caller.history.pipe(
    Effect.map(
      (projects) => sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,
          'machine',s.machine,'from',r.source_ordinal,'numbering',r.source_numbering)
        from retained_history_sessions s where s.session=r.source_session
          and ${readableBy(sql, { owner: caller.owner, projects }, "s")})`,
    ),
    Effect.catchTag("Denied", () => Effect.succeed(sql`null`)),
  );

  return sql`case when r.source_session is null then ${receipt} else ${message} end`;
});
