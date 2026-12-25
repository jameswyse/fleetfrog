import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

import { isoTime } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

const versionRecorded = {
  "claude-code": "throughout",
  codex: "at creation",
  opencode: "at creation",
  zcode: "at creation",
  deepseek: "never",
  "grok-build": "never",
  pi: "never",
  "kimi-code": "never",
  antigravity: "never",
} satisfies Record<HistoryTool, "throughout" | "at creation" | "never">;

const toolsRecording = (...kinds: ReadonlyArray<(typeof versionRecorded)[HistoryTool]>) =>
  Object.entries(versionRecorded)
    .filter(([, recorded]) => kinds.includes(recorded))
    .map(([tool]) => tool);

const versionedTools = toolsRecording("throughout", "at creation");
const toolsKeepingFirstVersion = toolsRecording("at creation");

const decodeVersions = Schema.decodeUnknownEffect(Schema.Array(SessionVersion));

const copiedFromAnotherMachine = (sql: SqlClient.SqlClient, reader: HistoryReader) =>
  sql`(s.fork_seen_at is not null and exists(
    select 1 from retained_history_sessions original join history_activity a using(owner,session)
    where original.started_at=s.started_at and original.tool=s.tool
      and original.machine is distinct from s.machine
      and (original.fork_seen_at is null
        or (original.fork_seen_at,original.session)<(s.fork_seen_at,s.session))
      and a.source='log' and a.kind='settings' and a.key=seen.key
      and ${readableBy(sql, reader, "original")}
  ))`;

function withItsVersion(sql: SqlClient.SqlClient, reader: HistoryReader) {
  const keepsItsFirstVersion = sql`s.tool=any(${toolsKeepingFirstVersion}::text[])`;

  return sql`cross join lateral (
      select a.key,a.at,a.details->>'version' as version from history_activity a
      where a.owner=${reader.owner} and a.session=s.session and a.source='log'
        and a.kind='settings' and a.reader>0 and a.at is not null
        and a.details->>'version' is not null
      order by case when ${keepsItsFirstVersion} then a.at end,a.at desc limit 1
    ) seen
    where not (${keepsItsFirstVersion} and s.fork_seen_at is not null)
      and not ${copiedFromAnotherMachine(sql, reader)}`;
}

export const readSessionVersions = Effect.fn("readSessionVersions")(function* (
  reader: HistoryReader,
  machine?: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with sessions as materialized (
      select s.session,s.machine,s.tool,s.started_at,s.active_at,s.fork_seen_at
      from retained_history_sessions s join machines m on m.id=s.machine and m.has_sessions
      where ${readableBy(sql, reader, "s")} and s.tool=any(${versionedTools}::text[])
        ${machine === undefined ? sql`` : sql`and s.machine=${machine}`}
      order by s.started_at desc nulls last
    ), newest as materialized (
      select used.machine,used.tool,found.since from (
        select machine,tool,array_agg(session) as sessions
        from sessions group by machine,tool
      ) used cross join lateral (
        select least(seen.at,s.active_at) as since
        from unnest(used.sessions) as listed(session)
        join retained_history_sessions s on s.owner=${reader.owner} and s.session=listed.session
        ${withItsVersion(sql, reader)}
        limit 1
      ) found
    )
    select distinct on (s.machine,s.tool) s.machine,s.tool,seen.version,
      ${isoTime(sql, sql`seen.at`)} as "seenAt"
    from newest join sessions s on s.machine=newest.machine and s.tool=newest.tool
      and coalesce(s.active_at,'infinity')>=newest.since
    ${withItsVersion(sql, reader)}
    order by s.machine,s.tool,seen.at desc,seen.version desc`.pipe(Effect.flatMap(decodeVersions));
});
