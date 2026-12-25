import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const slashCommandPrompts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with commands as materialized (
      select owner,session,ordinal,prompt as counted from history_events
      where kind='user' and body collate pg_c_utf8 like '%<command-message>%'
        and body ~ ${"^\\s*<command-message>[^<]*</command-message>\\s*<command-name>/"}
    ), corrected as (
      update history_events e set prompt=true from commands c
      where e.owner=c.owner and e.session=c.session and e.ordinal=c.ordinal and not c.counted
    )
    update history_sessions s set prompts=s.prompts+c.added,read_events=0
    from (
      select owner,session,(count(*) filter (where not counted and ordinal<events))::integer as added
      from commands join history_sessions using(owner,session) group by owner,session
    ) c
    where s.owner=c.owner and s.session=c.session`;
});
