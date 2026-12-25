import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Statement } from "effect/sql";

export const replacedSlashCommands = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const correct = (
    events: "history_events" | "history_replacement_events",
    transcripts: "history_sessions" | "history_replacements",
    chosen: Statement.Fragment,
    changes: Statement.Fragment,
  ) =>
    sql`with corrected as (
        update ${sql(events)} e set prompt=true from ${sql(transcripts)} t
        where t.owner=e.owner and t.session=e.session and ${chosen}
          and not e.prompt and e.kind='user'
          and e.body collate pg_c_utf8 like '%<command-message>%'
          and e.body ~ ${"^\\s*<command-message>[^<]*</command-message>\\s*<command-name>/"}
        returning e.owner,e.session,e.ordinal<t.events as received
      )
      update ${sql(transcripts)} t set prompts=t.prompts+c.added${changes}
      from (
        select owner,session,(count(*) filter (where received))::integer as added
        from corrected group by owner,session
      ) c
      where t.owner=c.owner and t.session=c.session`;

  yield* correct("history_replacement_events", "history_replacements", sql`true`, sql``);
  yield* correct("history_events", "history_sessions", sql`t.replaced>0`, sql`,read_events=0`);
});
