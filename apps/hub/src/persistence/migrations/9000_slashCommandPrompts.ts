import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const slashCommandPrompts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with corrected as (
      update history_events set prompt=true
      where kind='user' and not prompt and body collate pg_c_utf8 like '%<command-message>%'
        and body ~ ${"^\\s*<command-message>[^<]*</command-message>\\s*<command-name>/"}
      returning owner,session,ordinal
    )
    update history_sessions s set prompts=s.prompts+c.count,read_events=0
    from (
      select owner,session,count(*)::integer as count
      from corrected join history_sessions using(owner,session)
      where ordinal<events group by owner,session
    ) c
    where s.owner=c.owner and s.session=c.session`;
});
