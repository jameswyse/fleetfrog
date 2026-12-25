import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

import { isoTime } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeVersions = Schema.decodeUnknownEffect(Schema.Array(SessionVersion));

const keepsItsFirstVersion = (sql: SqlClient.SqlClient) =>
  sql`s.tool in ('codex','opencode','zcode')`;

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

export const readSessionVersions = Effect.fn("readSessionVersions")(function* (
  reader: HistoryReader,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select distinct on (s.machine,s.tool) s.machine,s.tool,seen.version,
      ${isoTime(sql, sql`seen.at`)} as "seenAt"
    from retained_history_sessions s
    join machines m on m.id=s.machine and m.has_sessions
    cross join lateral (
      select a.key,a.at,a.details->>'version' as version from history_activity a
      where a.owner=s.owner and a.session=s.session and a.source='log' and a.kind='settings'
        and a.reader>0 and a.at is not null and a.details->>'version' is not null
      order by case when ${keepsItsFirstVersion(sql)} then a.at end,a.at desc limit 1
    ) seen
    where ${readableBy(sql, reader, "s")}
      and not (${keepsItsFirstVersion(sql)} and s.fork_seen_at is not null)
      and not ${copiedFromAnotherMachine(sql, reader)}
    order by s.machine,s.tool,seen.at desc,seen.version desc`.pipe(Effect.flatMap(decodeVersions));
});
