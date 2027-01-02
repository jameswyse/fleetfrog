import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { retainedSessionColumns } from "./0106_threadMessages.ts";

export const sessionsEndedShort = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions add column ended_short boolean not null default false`;

  yield* sql`create or replace view retained_history_sessions as
    select ${retainedSessionColumns(sql)},ended_short
    from history_sessions h where not purged`;
});
