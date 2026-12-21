import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  SearchResults,
  SessionList,
  SessionPage,
  Usage,
  eventsPerWindow,
  windowSize,
} from "@fleetfrog/protocol/domain/history";

import { executorCalls, maxExecutorResultBytes } from "./executorCalls.ts";
import { projectUsage } from "./projectUsage.ts";
import { reconcileUsage } from "./reconcileUsage.ts";

import type { Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { HistoryRead, SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeHits = Schema.decodeUnknownEffect(SearchResults.fields.hits);
const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);
const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(SessionPage.fields.session));

const decodePage = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...SessionPage.fields.events.value.fields,
      resultBody: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
);

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

const decodeCalls = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      count: Schema.Int,
      request: Schema.NullOr(Schema.Int),
      result: Schema.NullOr(Schema.Int),
    }),
  ),
);

const linkTools = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  page: typeof SessionPage.Type.events,
) {
  const ids = page.flatMap(({ event }) => ("call" in event ? [event.call] : []));

  if (!ids.length) {
    return page;
  }

  const sql = yield* SqlClient.SqlClient;

  const pairs = yield* sql`select details::json->>'call' as id, count(*)::int as count,
    min(ordinal) filter (where kind='call') as request,
    min(ordinal) filter (where kind='result') as result
    from history_events where owner=${owner} and session=${session} and kind in ('call','result')
    and details::json->>'call' in ${sql.in(ids)}
    group by 1`.pipe(Effect.flatMap(decodeCalls));

  const calls = new Map(pairs.map((pair) => [pair.id, pair]));

  return page.map<(typeof page)[number]>((entry) => {
    const { event } = entry;

    if (!("call" in event)) {
      return entry;
    }

    const pair = calls.get(event.call);

    if (!pair || pair.count === 1) {
      return { ...entry, counterpart: "missing" };
    }

    const { request, result } = pair;

    if (pair.count !== 2 || request === null || result === null || request >= result) {
      return { ...entry, counterpart: "ambiguous" };
    }

    return { ...entry, counterpart: event.kind === "call" ? result : request };
  });
});

const sessionsPerPage = 20;

const listSessions = Effect.fnUntraced(function* (
  visible: Statement.Fragment,
  input: Extract<HistoryRead, { _tag: "Sessions" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const position = sql`(coalesce("startedAt",'') || '/' || session::text) collate "C"`;
  const before = input.before ? sql`where ${position} < ${input.before}` : sql``;

  const rows = yield* sql`with headers as (
      select s.owner,s.session,s.project,s.tool,s.source,s.machine,s.events,s.events<s.target as incomplete,
        e.body,e.details::json->>'at' as recorded
      from retained_history_sessions s left join history_events e
        on e.owner=s.owner and e.session=s.session and e.ordinal=0
      where ${visible}
    ), dated as (
      select *,case when recorded ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'
        and pg_input_is_valid(recorded,'timestamptz')
        then to_char(recorded::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        end as "startedAt" from headers
    ), page as (
      select * from dated ${before} order by ${position} desc limit ${sessionsPerPage + 1}
    )
    select session,project,tool,source,machine,events,incomplete,"startedAt",
      case when octet_length(body)<=4096 and starts_with(body,'/') then body end as folder,
      (select left(e.body,180) from history_events e where e.owner=page.owner
        and e.session=page.session and e.kind='user'
        and e.body !~ '^# AGENTS[.]md instructions for [^[:cntrl:]]+[[:space:]]+<INSTRUCTIONS>'
        and not (starts_with(e.body,'<environment_context>')
          and e.body ~ '</environment_context>[[:space:]]*$')
        order by e.ordinal limit 1) as preview
    from page order by ${position} desc`.pipe(Effect.flatMap(decodeList));

  const sessions = rows.slice(0, sessionsPerPage);
  const last = sessions.at(-1);

  return {
    sessions,
    before:
      last && rows.length > sessionsPerPage ? `${last.startedAt ?? ""}/${last.session}` : null,
  };
});

interface HistoryReader {
  readonly owner: UserId;
  readonly projects: ProjectSelection;
}

const visibleHistory = Effect.fnUntraced(function* (
  { owner, projects }: HistoryReader,
  project?: string,
) {
  const sql = yield* SqlClient.SqlClient;

  if (project && projects !== "all" && !projects.includes(project)) {
    return null;
  }

  const visible = sql`s.owner=${owner}
    ${projects === "all" ? sql`` : sql`and s.required_projects <@ ${projects}::text[]`}
    ${project ? sql`and s.project=${project}` : sql``}`;

  return visible;
});

export const readSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Extract<HistoryRead, { _tag: "Sessions" }>,
) {
  const visible = yield* visibleHistory(reader, input.project);

  return visible ? yield* listSessions(visible, input) : null;
});

export const readUsage = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Extract<HistoryRead, { _tag: "Usage" }>,
) {
  const visible = yield* visibleHistory(reader, input.project);

  return visible ? yield* projectUsage(visible) : null;
});

export const searchHistory = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Extract<HistoryRead, { _tag: "Search" }>,
) {
  const visible = yield* visibleHistory(reader, input.project);

  if (!visible) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;
  const needle = input.text;
  const literal = "%" + needle.replace(/[\\%_]/g, "\\$&") + "%";
  const before = input.before ? sql`and e.id<${input.before}::bigint` : sql``;

  const hits =
    yield* sql`select e.id::text,s.project,s.tool,e.session,e.ordinal,e.kind,strpos(e.body,${needle})-1 as "offset",
     substring(e.body from greatest(1,strpos(e.body,${needle})-80) for length(${needle}::text)+160) as snippet,
     s.events<s.target as incomplete
     from history_events e join retained_history_sessions s using(owner,session)
     where ${visible} ${before} and e.body like ${literal}
     order by e.id desc limit 51`.pipe(Effect.flatMap(decodeHits));

  return { hits: hits.slice(0, 50), before: hits.length > 50 ? (hits[49]?.id ?? null) : null };
});

export const readSession = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Extract<HistoryRead, { _tag: "Session" }>,
) {
  const { owner } = reader;
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader);

  if (!visible) {
    return null;
  }

  const [session] =
    yield* sql`select project,import_project as "importProject",tool,native_session as "nativeSession",
     required_projects as "requiredProjects",source,machine,events,events<target as incomplete
   from retained_history_sessions s where ${visible} and s.session=${input.session} for share`.pipe(
      Effect.flatMap(decodeSessions),
    );

  if (!session) {
    return null;
  }

  const observations = yield* sql`select details from history_events where owner=${owner}
   and session=${input.session} and kind='usage' order by ordinal`.pipe(
    Effect.flatMap(decodeUsage),
  );

  const from =
    input.window === "latest" ? Math.max(0, session.events - eventsPerWindow) : (input.from ?? 0);

  const window = input.window === "latest" ? { ordinal: from, offset: 0 } : input.window;

  const rows = yield* (
    window
      ? sql`select ordinal,coalesce(length(body),0) as length,details::jsonb ||
        case when body is null then '{}'::jsonb else jsonb_build_object('body',
          substring(body from case when ordinal=${window.ordinal}
            then ${window.offset + 1}::integer else 1 end for ${windowSize}::integer)) end as event,
        case when kind='result' and octet_length(body)<=${maxExecutorResultBytes}
          and strpos(body,'"call_')>0 then body end as "resultBody"
        from history_events where owner=${owner} and session=${input.session}
        and ordinal>=${from} order by ordinal limit ${eventsPerWindow}`
      : sql`select ordinal, details::jsonb ||
   case when body is null then '{}'::jsonb else jsonb_build_object('body',body) end as event
   from (select ordinal,body,details,coalesce(sum(octet_length(body)) over (order by ordinal rows between unbounded preceding and 1 preceding),0) as preceding_bytes
   from history_events where owner=${owner} and session=${input.session}
   and ordinal>=${from} order by ordinal limit 50) page
   where preceding_bytes<4194304 order by ordinal`
  ).pipe(Effect.flatMap(decodePage));

  const events = rows.map(({ resultBody, ...entry }) => {
    if (entry.event.kind !== "result" || resultBody === null) {
      return entry;
    }

    const calls = executorCalls(resultBody ?? entry.event.body);

    return Array.isArrayNonEmpty(calls) ? { ...entry, executorCalls: calls } : entry;
  });

  const next = from + events.length;
  const { reported, usage } = reconcileUsage(observations.map((row) => row.details));

  return {
    session,
    events: yield* linkTools(owner, input.session, events),
    reported,
    usage,
    from: next < session.events ? next : null,
  };
});
