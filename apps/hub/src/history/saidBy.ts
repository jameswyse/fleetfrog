import { hasText } from "./searchText.ts";
import {
  afterWrappedWords,
  beforeOwnWords,
  openingAgentNote,
  openingCommand,
  openingWrapper,
  tagsInCommand,
} from "./sessionSummary.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { Speaker } from "@fleetfrog/protocol/domain/history";

import type { SearchTerms } from "./searchText.ts";
import type { HistoryReader } from "./visibleHistory.ts";

type Sql = SqlClient.SqlClient;

export interface Said {
  readonly sessions: Statement.Fragment;
  readonly titles: boolean;
  readonly events: (event: string) => Statement.Fragment;
  readonly among: (matches: Statement.Fragment) => Statement.Fragment;
  readonly recorded: Statement.Fragment;
}

export function saidByAnyone(sql: Sql): Said {
  return {
    sessions: sql`true`,
    titles: true,
    events: () => sql`true`,
    among: (matches) => matches,
    recorded: sql`(select *,0 as skipped from history_events)`,
  };
}

export function saidBy(
  sql: Sql,
  { owner }: HistoryReader,
  speaker: Speaker,
  text: SearchTerms,
): Said {
  const fromOwnWords = (body: Statement.Fragment) =>
    sql`regexp_replace(${body},${beforeOwnWords},'')`;

  const withoutCommandTags = (words: Statement.Fragment) =>
    tagsInCommand.reduce(
      (masked, tag) => sql`replace(${masked},${tag},${" ".repeat(tag.length)})`,
      words,
    );

  const ownWords = (body: Statement.Fragment) => sql`case when ${body} ~ ${openingWrapper}
    then regexp_replace(${fromOwnWords(body)},${afterWrappedWords},'')
    when ${body} ~ ${openingCommand} then ${withoutCommandTags(fromOwnWords(body))}
    else ${fromOwnWords(body)} end`;

  const saidEvents = (event: string) => {
    const kind = sql`${sql(event)}.kind`;
    const body = sql`${sql(event)}.body`;
    const byAgent = sql`${body} ~ ${openingAgentNote}`;

    const fromParent = sql`exists(select 1 from history_sessions own where own.parent is not null
      and own.owner=${sql(event)}.owner and own.session=${sql(event)}.session)`;

    const matchingPrompt = (sent: Statement.Fragment) =>
      sql`case when ${sql(event)}.prompt and ${hasText(sql, body, text)}
        then ${hasText(sql, ownWords(body), text)} and ${sent} else false end`;

    switch (speaker) {
      case "person":
        return matchingPrompt(sql`not ${byAgent}`);
      case "agent":
        return sql`(${kind}='assistant' or ${matchingPrompt(sql`(${byAgent} or ${fromParent})`)})`;
      case "tool":
        return sql`${kind} in ('call','result')`;

      default: {
        const _exhaustive: never = speaker;

        return _exhaustive;
      }
    }
  };

  return {
    sessions: speaker === "person" ? sql`s.parent is null` : sql`true`,
    titles: false,
    events: saidEvents,
    among: (matches) => sql`(select m.session,m.ordinal from ${matches} m(session,ordinal)
      join history_events e on e.owner=${owner} and e.session=m.session and e.ordinal=m.ordinal
      where ${saidEvents("e")})`,
    recorded: sql`(select r.owner,r.session,r.ordinal,r.kind,r.details,message.body,message.skipped
      from history_events r cross join lateral (
        select case when r.prompt then ${ownWords(sql`r.body`)} else r.body end as body,
          case when r.prompt then length(r.body)-length(${fromOwnWords(sql`r.body`)}) else 0 end as skipped
        offset 0
      ) message)`,
  };
}
