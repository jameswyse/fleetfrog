import { sentByAgent } from "./apps/sessionApps.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { Speaker } from "@fleetfrog/protocol/domain/history";

type Sql = SqlClient.SqlClient;

export interface Said {
  readonly sessions: Statement.Fragment;
  readonly events: (event: string) => Statement.Fragment;
  readonly among: (matches: Statement.Fragment) => Statement.Fragment;
}

export function saidByAnyone(sql: Sql): Said {
  return { sessions: sql`true`, events: () => sql`true`, among: (matches) => matches };
}

function saidEvents(sql: Sql, speaker: Speaker, event: string) {
  const kind = sql`${sql(event)}.kind`;

  switch (speaker) {
    case "person":
      return sql`(${sql(event)}.prompt and ${sql(event)}.body !~ all(${sentByAgent}::text[]))`;
    case "agent":
      return sql`${kind}='assistant'`;
    case "tool":
      return sql`${kind} in ('call','result')`;

    default: {
      const _exhaustive: never = speaker;

      return _exhaustive;
    }
  }
}

export function saidBy(sql: Sql, speaker: Speaker): Said {
  return {
    sessions: speaker === "person" ? sql`s.parent is null` : sql`true`,
    events: (event) => saidEvents(sql, speaker, event),
    among: (matches) => sql`(select m.session,m.ordinal from ${matches} m(session,ordinal)
      join retained_history_sessions s using(session)
      join history_events e on e.owner=s.owner and e.session=s.session and e.ordinal=m.ordinal
      where ${saidEvents(sql, speaker, "e")})`,
  };
}
