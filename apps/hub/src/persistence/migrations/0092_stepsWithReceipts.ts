import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const stepsWithReceipts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create index history_receipts_by_session on history_events using hash(session)
    where record_receipts is not null`;
});
