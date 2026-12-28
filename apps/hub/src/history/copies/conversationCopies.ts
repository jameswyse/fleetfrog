import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { containsText, hasText, inSessions } from "../searchText.ts";
import { readableBy } from "../visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { Said } from "../saidBy.ts";
import type { SearchTerms } from "../searchText.ts";
import type { HistoryReader } from "../visibleHistory.ts";

type Sql = SqlClient.SqlClient;

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

export function comparedKind(sql: Sql, event: string) {
  return sql`case ${sql(event)}.kind when 'compaction' then 'user' else ${sql(event)}.kind end`;
}

export function latestCopy(sql: Sql, reader: HistoryReader, session: string) {
  return reader.projects === "all"
    ? sql`${sql(session)}.copy_of`
    : sql`(select latest.session from retained_history_sessions latest
        where latest.session=${sql(session)}.copy_of and ${readableBy(sql, reader, "latest")})`;
}

export function isEarlierCopy(sql: Sql, reader: HistoryReader, session: string) {
  return sql`(${sql(session)}.copy_of is not null and ${latestCopy(sql, reader, session)} is not null)`;
}

export function hasLaterCopy(
  sql: Sql,
  reader: HistoryReader,
  session: string,
  fits: (copy: string) => Statement.Fragment,
) {
  const position = (copy: string) =>
    sql`(coalesce(${sql(copy)}.active_at,'-infinity'),${sql(copy)}.session)`;

  return sql`(${sql(session)}.copy_of is not null and exists(
    select 1 from (
      select copy.* from (select ${latestCopy(sql, reader, session)} as session) latest
      join retained_history_sessions copy
        on (copy.session=latest.session or copy.copy_of=latest.session
          and ${position("copy")}>${position(session)})
      offset 0
    ) later where ${readableBy(sql, reader, "later")} and ${fits("later")}
  ))`;
}

function shownAs(sql: Sql, reader: HistoryReader, session: string) {
  return sql`coalesce(${latestCopy(sql, reader, session)},${sql(session)}.session)`;
}

export function sharesConversation(
  sql: Sql,
  reader: HistoryReader,
  { member, session }: { readonly member: string; readonly session: string },
) {
  const latest = shownAs(sql, reader, session);

  return sql`(${sql(member)}.session=${latest} or ${sql(member)}.copy_of=${latest})`;
}

export function conversationSessions(sql: Sql, reader: HistoryReader, session: string) {
  return sql`array(
    select member.session
    from (select ${shownAs(sql, reader, session)} as latest) shown
    join retained_history_sessions member
      on member.session=shown.latest or member.copy_of=shown.latest
    where ${readableBy(sql, reader, "member")}
  )`;
}

export function firstCopy(sql: Sql, reader: HistoryReader, session: string) {
  return sql`(select member.session from retained_history_sessions member
    where member.session=any(${conversationSessions(sql, reader, session)})
      and member.owner=${reader.owner}
    order by member.fork_seen_at nulls first,member.active_at nulls first,member.session limit 1)`;
}

const isLaterCopy = (sql: Sql, reader: HistoryReader) =>
  sql`other.copy_of=s.copy_of and ${readableBy(sql, reader, "other")}
    and (other.active_at,other.session)>(s.active_at,s.session)
    and f.owner=other.owner and f.session=other.session and f.ordinal=any(other.unshared)`;

export function inNoLaterCopy(sql: Sql, reader: HistoryReader) {
  return sql`not exists(
    select 1 from retained_history_sessions other cross join history_events f
    where ${isLaterCopy(sql, reader)} and ${comparedKind(sql, "f")}=${comparedKind(sql, "e")} and f.body=e.body
  )`;
}

export function copyMatches(sql: Sql, copy: string, text: SearchTerms, said: Said) {
  const titled = said.titles ? sql`or ${hasText(sql, sql`${sql(copy)}.title`, text)}` : sql``;

  return sql`(exists(select 1 from history_events f
    where f.owner=${sql(copy)}.owner and f.session=${sql(copy)}.session
      and ${inSessions(sql, sql`array[${sql(copy)}.session]`, text, "f")}
      and ${containsText(sql, text, "f")} and ${said.events("f")}) ${titled})`;
}

export function noLaterCopyMatches(
  sql: Sql,
  reader: HistoryReader,
  { text, said, latestListed }: { text: SearchTerms; said: Said; latestListed: Statement.Fragment },
) {
  const matches = sql`${containsText(sql, text, "f")} and ${said.events("f")}`;

  return sql`not exists(
      select 1 from history_events f
      where f.owner=s.owner and f.session=s.copy_of
        and ${inSessions(sql, sql`array[s.copy_of]`, text, "f")} and ${matches}
    )
    and not exists(
      select 1 from retained_history_sessions other cross join history_events f
      where ${isLaterCopy(sql, reader)} and ${matches}
    )
    ${
      said.titles
        ? sql`and not exists(
            select 1 from retained_history_sessions latest
            where latest.session=s.copy_of and ${latestListed}
              and ${hasText(sql, sql`latest.title`, text)}
          )`
        : sql``
    }`;
}

export const readEarlierCopies = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const copies = yield* sql`select s.session from retained_history_sessions s
    where s.copy_of=${session} and ${readableBy(sql, reader, "s")}
    order by s.active_at desc nulls last,s.session`.pipe(Effect.flatMap(decodeSessions));

  return copies.map((copy) => copy.session);
});

export function conversationRecordings(
  sql: Sql,
  reader: HistoryReader,
  chosen: Statement.Fragment,
) {
  return sql`with recursive recordings as (
      select s.session as root,member.session,member.started_at
      from retained_history_sessions s join retained_history_sessions member
        on member.owner=s.owner and member.session=any(${conversationSessions(sql, reader, "s")})
      where ${chosen} and ${readableBy(sql, reader, "s")}
      union
      select r.root,member.session,member.started_at from recordings r
      join retained_history_sessions h on h.unplaced_fork_of=r.session
        and (h.started_at=r.started_at or h.started_at is null and h.events<h.target)
      join retained_history_sessions member
        on member.owner=h.owner and member.session=any(${conversationSessions(sql, reader, "h")})
      where ${readableBy(sql, reader, "h")}
    )
    select root,session from recordings`;
}

export const recordingsOfConversation = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const recordings = yield* conversationRecordings(sql, reader, sql`s.session=${session}`).pipe(
    Effect.flatMap(decodeSessions),
  );

  return recordings.map((recording) => recording.session);
});

export const separateCodexCopies = Effect.fnUntraced(function* (
  owner: HistoryReader["owner"],
  sessions: readonly (typeof SessionId.Type)[],
) {
  if (sessions.length === 0) {
    return;
  }

  const sql = yield* SqlClient.SqlClient;
  yield* sql`update history_sessions set copy_of=null,unshared='{}',compared_events=0
    where owner=${owner} and source_tool is null
      and (copy_of=any(${sessions}::uuid[]) or session=any(${sessions}::uuid[]))
      and (fork_of is not null or exists(
        select 1 from history_sessions front where front.owner=${owner}
          and front.session=history_sessions.copy_of and front.fork_of is not null
      ))`;
});

export const compareMovedForks = Effect.fnUntraced(function* (
  owner: HistoryReader["owner"],
  sessions: readonly (typeof SessionId.Type)[],
) {
  if (sessions.length === 0) {
    return;
  }

  const sql = yield* SqlClient.SqlClient;
  yield* sql`update history_sessions set compared_events=0
    where owner=${owner} and source_tool is null and copy_of is null
      and (fork_of=any(${sessions}::uuid[]) or session=any(${sessions}::uuid[]))
      and (fork_of is not null or exists(
        select 1 from history_sessions fork where fork.owner=${owner}
          and fork.fork_of=history_sessions.session
      ))`;
});
