import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const asBefore = JSON.stringify({
  every: "day",
  keepDaily: 0,
  keepWeekly: 0,
  keepMonthly: 0,
  keepYearly: 0,
});

export const backupPeriods = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update settings set backup_json = (backup_json::jsonb || ${asBefore}::jsonb)::text
    where backup_json is not null`;
});
