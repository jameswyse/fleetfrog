import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const resetsClearedLate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const clearedLate = sql`e.tool='antigravity' and e.kind='early' and e.minutes>=1440
    and e.last_read_at<=e.due_at-make_interval(mins=>e.minutes)*23/24`;

  yield* sql`delete from limit_resets e using limit_resets s
    where ${clearedLate} and s.kind='scheduled'
      and (s.owner,s.tool,s.account)=(e.owner,e.tool,e.account)
      and s.name is not distinct from e.name and s.minutes=e.minutes
      and s.due_at>e.due_at-make_interval(mins=>e.minutes)*2+interval '5 minutes'
      and s.noticed_at>=e.due_at-make_interval(mins=>e.minutes)-interval '5 minutes'
      and s.noticed_at<=e.last_read_at`;

  yield* sql`update limit_resets e
    set kind='scheduled',due_at=e.due_at-make_interval(mins=>e.minutes)
    where ${clearedLate}`;
});
