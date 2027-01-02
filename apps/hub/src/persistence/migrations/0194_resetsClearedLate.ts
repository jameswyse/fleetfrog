import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const resetsClearedLate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update limit_resets
    set kind='scheduled',due_at=due_at-make_interval(mins=>minutes)
    where tool='antigravity' and kind='early' and minutes>=1440
      and last_read_at<=due_at-make_interval(mins=>minutes)*23/24`;
});
