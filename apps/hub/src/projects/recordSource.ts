import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { readableSource } from "../history/receiptSources.ts";
import { readableOrigin } from "../history/reportedOrigin.ts";
import { writtenKey } from "../history/saveWriters.ts";
import { historyReader, readableBy } from "../history/visibleHistory.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

export const recordReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`r.owner`,
  key: sql`r.project_id||':'||r.command_id||':'||r.record_id`,
  written: writtenKey(sql, sql`r.record_id`),
  at: sql`r.recorded_at`,
});

export const recordSource = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;

  return yield* historyReader(caller).pipe(
    Effect.map((reader) => {
      const message = sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,
          'machine',s.machine,'from',r.source_ordinal,'numbering',r.source_numbering)
        from retained_history_sessions s where s.session=r.source_session
          and ${readableBy(sql, reader, "s")})`;

      return {
        reported: readableOrigin(sql, reader),
        source: sql`case when r.source_session is null
        then ${readableSource(sql, reader, recordReceipt(sql))} else ${message} end`,
      };
    }),
    Effect.catchTag("Denied", () =>
      Effect.succeed({ source: sql`null::json`, reported: readableOrigin(sql) }),
    ),
  );
});
