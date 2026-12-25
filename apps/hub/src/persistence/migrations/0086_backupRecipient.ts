import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const backupRecipient = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table settings add column backup_recipient text`;
});
