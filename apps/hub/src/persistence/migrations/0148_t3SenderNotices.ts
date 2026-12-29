import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { openingAgentNote } from "../../history/sessionSummary.ts";

export const t3SenderNotices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions s set read_events=0
    where not purged and parent is null and sender is null and read_events>0
      and (select case when body like '%sent this message, not the user. %]%'
          then body ~ ${openingAgentNote} else false end
        from history_events e
        where e.owner=s.owner and e.session=s.session and e.prompt
        order by ordinal limit 1)`;
});
