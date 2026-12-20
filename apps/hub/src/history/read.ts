import { Effect, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import {
  SearchResults,
  SessionList,
  SessionPage,
  Usage,
  eventsPerWindow,
  windowSize,
  ProjectUsage,
  SessionId,
} from "@fleetfrog/protocol/domain/history";

import { reconcileUsage } from "./events.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeHits = Schema.decodeUnknownEffect(SearchResults.fields.hits);
const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);
const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(SessionPage.fields.session));
const decodePage = Schema.decodeUnknownEffect(SessionPage.fields.events);

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

const decodeObservation = Schema.decodeUnknownEffect(
  Schema.Struct({
    project: ProjectUsage.fields.project,
    session: SessionId,
    incomplete: Schema.Boolean,
    details: Schema.NullOr(Schema.fromJsonString(Usage)),
  }),
);

function addKnown(left: number | null, right: number | null) {
  if (left === null) {
    return null;
  }

  const sum = left + (right ?? 0);

  return Number.isSafeInteger(sum) ? sum : null;
}

const projectUsage = Effect.fnUntraced(function* (owner: UserId, projectId?: string) {
  const sql = yield* SqlClient.SqlClient;
  const projects = new Map<string, ProjectUsage>();

  yield* sql`select s.project,s.session,s.events<s.target as incomplete,e.details
    from history_sessions s left join history_events e
      on e.owner=s.owner and e.session=s.session and e.kind='usage'
    where s.owner=${owner} and not s.purged ${projectId ? sql`and s.project=${projectId}` : sql``}
    order by s.session,e.ordinal`.stream.pipe(
    Stream.mapEffect((row) => decodeObservation(row)),
    Stream.groupAdjacentBy((row) => row.session),
    Stream.runForEach(([, rows]) =>
      Effect.sync(() => {
        const { project, incomplete } = rows[0];

        const { usage, reported } = reconcileUsage(
          rows.flatMap((row) => (row.details ? [row.details] : [])),
        );

        const prior = projects.get(project) ?? {
          sessions: 0,
          incomplete: 0,
          unknown: 0,
          unknownCached: 0,
          unknownReasoning: 0,
          input: 0,
          output: 0,
          cached: 0,
          reasoning: 0,
          unresolved: 0,
        };

        projects.set(project, {
          project,
          sessions: prior.sessions + 1,
          incomplete: prior.incomplete + Number(incomplete),
          unknown: prior.unknown + Number(!reported),
          unknownCached: prior.unknownCached + Number(!reported || usage.cached === null),
          unknownReasoning: prior.unknownReasoning + Number(!reported || usage.reasoning === null),
          input: addKnown(prior.input, usage.input),
          output: addKnown(prior.output, usage.output),
          cached: addKnown(prior.cached, usage.cached),
          reasoning: addKnown(prior.reasoning, usage.reasoning),
          unresolved: prior.unresolved + usage.unresolved,
        });
      }),
    ),
  );

  const totals = Array.from(projects.values(), (row) => ({
    ...row,
    input: row.unknown === row.sessions ? null : row.input,
    output: row.unknown === row.sessions ? null : row.output,
    cached: row.unknownCached === row.sessions ? null : row.cached,
    reasoning: row.unknownReasoning === row.sessions ? null : row.reasoning,
  }));

  return yield* Schema.decodeUnknownEffect(Schema.Array(ProjectUsage))(totals);
});

const sessionsPerPage = 20;

const listSessions = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<HistoryRead, { _tag: "Sessions" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const project = input.project ? sql`and s.project=${input.project}` : sql``;
  const position = sql`(coalesce("startedAt",'') || '/' || session::text) collate "C"`;
  const before = input.before ? sql`where ${position} < ${input.before}` : sql``;

  const rows = yield* sql`with headers as (
      select s.owner,s.session,s.project,s.source,s.machine,s.events,s.events<s.target as incomplete,
        e.body,e.details::json->>'at' as recorded
      from history_sessions s left join history_events e
        on e.owner=s.owner and e.session=s.session and e.ordinal=0
      where s.owner=${owner} and not s.purged ${project}
    ), dated as (
      select *,case when recorded ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'
        and pg_input_is_valid(recorded,'timestamptz')
        then to_char(recorded::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        end as "startedAt" from headers
    ), page as (
      select * from dated ${before} order by ${position} desc limit ${sessionsPerPage + 1}
    )
    select session,project,source,machine,events,incomplete,"startedAt",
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

export const readHistory = Effect.fnUntraced(function* (owner: UserId, input: HistoryRead) {
  const sql = yield* SqlClient.SqlClient;

  if (input._tag === "Sessions") {
    return yield* listSessions(owner, input);
  }

  if (input._tag === "Usage") {
    return yield* projectUsage(owner, input.project);
  }

  if (input._tag === "Search") {
    const needle = input.text;
    const literal = "%" + needle.replace(/[\\%_]/g, "\\$&") + "%";
    const project = input.project ? sql`and s.project=${input.project}` : sql``;
    const before = input.before ? sql`and e.id<${input.before}::bigint` : sql``;

    const hits =
      yield* sql`select e.id::text,s.project,e.session,e.ordinal,e.kind,strpos(e.body,${needle})-1 as "offset",
     substring(e.body from greatest(1,strpos(e.body,${needle})-80) for length(${needle}::text)+160) as snippet,
     s.events<s.target as incomplete
     from history_events e join history_sessions s using(owner,session)
     where e.owner=${owner} and not s.purged ${project} ${before} and e.body like ${literal}
     order by e.id desc limit 51`.pipe(Effect.flatMap(decodeHits));

    return { hits: hits.slice(0, 50), before: hits.length > 50 ? hits[49]?.id : null };
  }

  const [session] = yield* sql`select project,source,machine,events,events<target as incomplete
   from history_sessions where owner=${owner} and session=${input.session}
   and not purged for share`.pipe(Effect.flatMap(decodeSessions));

  if (!session) {
    return null;
  }

  const usage = yield* sql`select details from history_events where owner=${owner}
   and session=${input.session} and kind='usage' order by ordinal`.pipe(
    Effect.flatMap(decodeUsage),
  );

  const from =
    input.window === "latest" ? Math.max(0, session.events - eventsPerWindow) : (input.from ?? 0);

  const window = input.window === "latest" ? { ordinal: from, offset: 0 } : input.window;

  const events = yield* (
    window
      ? sql`select ordinal,coalesce(length(body),0) as length,details::jsonb ||
        case when body is null then '{}'::jsonb else jsonb_build_object('body',
          substring(body from case when ordinal=${window.ordinal}
            then ${window.offset + 1}::integer else 1 end for ${windowSize}::integer)) end as event
        from history_events where owner=${owner} and session=${input.session}
        and ordinal>=${from} order by ordinal limit ${eventsPerWindow}`
      : sql`select ordinal, details::jsonb ||
   case when body is null then '{}'::jsonb else jsonb_build_object('body',body) end as event
   from (select ordinal,body,details,coalesce(sum(octet_length(body)) over (order by ordinal rows between unbounded preceding and 1 preceding),0) as preceding_bytes
   from history_events where owner=${owner} and session=${input.session}
   and ordinal>=${from} order by ordinal limit 50) page
   where preceding_bytes<4194304 order by ordinal`
  ).pipe(Effect.flatMap(decodePage));

  const next = from + events.length;

  return {
    session,
    events,
    ...reconcileUsage(usage.map((row) => row.details)),
    from: next < session.events ? next : null,
  };
});
