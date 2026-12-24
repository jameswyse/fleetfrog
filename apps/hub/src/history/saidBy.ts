import { sentByAgent } from "./apps/sessionApps.ts";
import { openingSetup } from "./sessionSummary.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { Speaker } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

type Sql = SqlClient.SqlClient;

export interface Said {
  readonly sessions: Statement.Fragment;
  readonly events: (event: string) => Statement.Fragment;
  readonly among: (matches: Statement.Fragment) => Statement.Fragment;
  readonly recorded: Statement.Fragment;
}

export function saidByAnyone(sql: Sql): Said {
  return {
    sessions: sql`true`,
    events: () => sql`true`,
    among: (matches) => matches,
    recorded: sql`(select *,0 as setup from history_events)`,
  };
}

export function saidBy(sql: Sql, { owner }: HistoryReader, speaker: Speaker, text: string): Said {
  const phrase = `%${text.replace(/[\\%_]/g, "\\$&")}%`;

  const withoutSetup = (body: Statement.Fragment) =>
    sql`regexp_replace(${body},${openingSetup},'')`;

  const saidEvents = (event: string) => {
    const kind = sql`${sql(event)}.kind`;
    const body = sql`${sql(event)}.body`;
    const noted = sql`${withoutSetup(body)} ~ any(${sentByAgent}::text[])`;

    const fromParent = sql`exists(select 1 from history_sessions own where own.parent is not null
      and own.owner=${sql(event)}.owner and own.session=${sql(event)}.session)`;

    const matchingPrompt = (sent: Statement.Fragment) =>
      sql`case when ${sql(event)}.prompt and ${body} ilike ${phrase}
        then ${withoutSetup(body)} ilike ${phrase} and ${sent} else false end`;

    switch (speaker) {
      case "person":
        return matchingPrompt(sql`not ${noted}`);
      case "agent":
        return sql`(${kind}='assistant' or ${matchingPrompt(sql`(${noted} or ${fromParent})`)})`;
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
    events: saidEvents,
    among: (matches) => sql`(select m.session,m.ordinal from ${matches} m(session,ordinal)
      join history_events e on e.owner=${owner} and e.session=m.session and e.ordinal=m.ordinal
      where ${saidEvents("e")})`,
    recorded: sql`(select r.owner,r.session,r.ordinal,r.kind,r.details,message.body,
        length(r.body)-length(message.body) as setup
      from history_events r cross join lateral (
        select case when r.prompt then ${withoutSetup(sql`r.body`)} else r.body end as body offset 0
      ) message)`,
  };
}
