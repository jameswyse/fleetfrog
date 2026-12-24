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
}

export function saidByAnyone(sql: Sql): Said {
  return { sessions: sql`true`, events: () => sql`true`, among: (matches) => matches };
}

export function saidBy(sql: Sql, { owner }: HistoryReader, speaker: Speaker, text: string): Said {
  const phrase = `%${text.replace(/[\\%_]/g, "\\$&")}%`;

  const saidEvents = (event: string) => {
    const kind = sql`${sql(event)}.kind`;
    const body = sql`${sql(event)}.body`;
    const message = sql`regexp_replace(${body},${openingSetup},'')`;
    const byAgent = sql`${message} ~ any(${sentByAgent}::text[])`;

    const matchingPrompt = (written: Statement.Fragment) =>
      sql`case when ${sql(event)}.prompt and ${body} ilike ${phrase} then ${written} else false end`;

    switch (speaker) {
      case "person":
        return matchingPrompt(sql`not ${byAgent} and ${message} ilike ${phrase}`);
      case "agent":
        return sql`(${kind}='assistant' or ${matchingPrompt(sql`s.parent is not null or ${byAgent}`)})`;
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
      join retained_history_sessions s on s.owner=${owner} and s.session=m.session
      join history_events e on e.owner=s.owner and e.session=s.session and e.ordinal=m.ordinal
      where ${saidEvents("e")})`,
  };
}
