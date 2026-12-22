import { Array, Effect, Predicate, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  ConversationEntry,
  ConversationPage,
  Event,
  EventBody,
  SessionOutline,
  windowSize,
} from "@fleetfrog/protocol/domain/history";

import { executorCalls, executorResult } from "./executorCalls.ts";
import { isoTime, sessionHeader } from "./sessionHeader.ts";
import { excerptLength, promptExcerpt, readTime } from "./sessionSummary.ts";
import { sessionUsage } from "./sessionUsage.ts";
import { toolCounterparts } from "./toolCounterparts.ts";
import { openSession, readableBy } from "./visibleHistory.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const entriesPerPage = 200;
const maxPageBytes = 1024 * 1024;
const summaryLength = 160;

const setupOpening = "^\\s*(<|# AGENTS)";
const promptSample = 8 * excerptLength;

const summaryArguments = [
  "command",
  "cmd",
  "file_path",
  "notebook_path",
  "pattern",
  "query",
  "url",
  "path",
  "description",
];

const { repository, startedAt, activeAt, folder, title, reply, subagent, parent } =
  SessionOutline.fields.session.fields;

const decodeHeaders = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({ repository, startedAt, activeAt, folder, title, reply, subagent, parent }),
  ),
);

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int, body: Schema.String })),
);

const decodeSubagents = Schema.decodeUnknownEffect(SessionOutline.fields.subagents);

const [Message, Call] = ConversationEntry.members;
const next = ConversationPage.fields.next;
const { call } = Event.members[1].fields;

const decodeEntries = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ ...Message.fields, next }),
      Schema.Struct({
        ordinal: Call.fields.ordinal,
        kind: Call.fields.kind,
        name: Call.fields.name,
        summary: Call.fields.summary,
        call,
        next,
      }),
      Schema.Struct({ ordinal: Call.fields.ordinal, kind: Schema.Literal("result"), call, next }),
      Schema.Struct({ ordinal: Call.fields.ordinal, kind: Schema.Literal("setup"), next }),
    ]),
  ),
);

const decodeBody = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      kind: EventBody.fields.kind,
      body: EventBody.fields.body,
      length: EventBody.fields.length,
      resultBody: Schema.NullOr(Schema.String),
    }),
  ),
);

export const readOutline = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: Extract<HistoryRead, { _tag: "Outline" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = reader;
  const header = yield* openSession(reader, session);

  const [about] = yield* sql`select s.repository,${sessionHeader(sql, reader)}
    from retained_history_sessions s where s.owner=${owner} and s.session=${session}`.pipe(
    Effect.flatMap(decodeHeaders),
  );

  const prompts = yield* sql`select ordinal,
      case when body ~ ${setupOpening} then body else left(body,${promptSample}::integer) end as body
    from history_events where owner=${owner} and session=${session} and prompt
    order by ordinal`.pipe(Effect.flatMap(decodePrompts));

  const subagents = yield* sql`select s.session,s.title,s.prompts,
      ${isoTime(sql, sql`s.started_at`)} as "startedAt"
    from retained_history_sessions s where ${readableBy(sql, reader, "s")} and s.parent=${session}
    order by s.started_at nulls last,s.session`.pipe(Effect.flatMap(decodeSubagents));

  const { reported, usage } = yield* sessionUsage(owner, session);

  return {
    session: { ...header, ...about },
    tokens: reported ? usage.input + usage.output : null,
    prompts: prompts.flatMap(({ ordinal, body }) => {
      const text = promptExcerpt(body);

      return text === null ? [] : [{ ordinal, text }];
    }),
    subagents,
  };
});

function callSummary(sql: SqlClient.SqlClient) {
  return sql`(select left(btrim(regexp_replace(left(coalesce((
        select value from unnest(${summaryArguments}::text[]) with ordinality listed(name,position)
        cross join lateral (select case jsonb_typeof(input->name)
          when 'string' then input->>name
          when 'array' then (select string_agg(word,' ') from jsonb_array_elements_text(input->name) word)
          end as value) argument
        where value ~ '[^[:space:]]' order by position limit 1
      ),e.body),4096),'[[:space:]]+',' ','g')),${summaryLength}::integer)
    from (select case when octet_length(e.body)<=1048576 and pg_input_is_valid(e.body,'jsonb')
      then case when jsonb_typeof(e.body::jsonb)='object' then e.body::jsonb end end as input offset 0) arguments)`;
}

export const readConversation = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, from }: Extract<HistoryRead, { _tag: "Conversation" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = reader;
  yield* openSession(reader, session);

  const rows = yield* sql`with entries as (
      select e.ordinal,case when e.kind in ('developer','system') or e.kind='user' and not e.prompt
          then 'setup' else e.kind end as kind,
        e.details::json->>'at' as at,
        e.details::json->>'model' as model,e.details::json->>'name' as name,
        e.details::json->>'call' as call,
        case when e.kind in ('user','assistant') then left(e.body,${windowSize}::integer) end as text,
        case when e.kind in ('user','assistant') then length(e.body) end as length,
        case when e.kind='call' then ${callSummary(sql)} end as summary
      from history_events e where e.owner=${owner} and e.session=${session} and e.ordinal>=${from}
        and e.kind in ('user','assistant','developer','system','call','result')
      order by e.ordinal limit ${entriesPerPage + 1}
    ), measured as (
      select *,row_number() over (order by ordinal) as position,
        lead(ordinal) over (order by ordinal) as next,
        coalesce(sum(octet_length(text)) over (order by ordinal
          rows between unbounded preceding and 1 preceding),0) as preceding_bytes
      from entries
    )
    select ordinal,kind,at,model,name,call,text,length,summary,next from measured
    where position<=${entriesPerPage} and preceding_bytes<${maxPageBytes}
    order by ordinal`.pipe(Effect.flatMap(decodeEntries));

  const counterpart = yield* toolCounterparts(
    owner,
    session,
    rows.flatMap((row) => ("call" in row ? [row] : [])),
  );

  const entries = rows.flatMap((row): readonly ConversationEntry[] => {
    if (row.kind === "call") {
      const { ordinal, kind, name, summary } = row;
      const result = counterpart(row);

      return [{ ordinal, kind, name, summary, result: Predicate.isNumber(result) ? result : null }];
    }

    if (row.kind === "result" && Predicate.isNumber(counterpart(row))) {
      return [];
    }

    if (row.kind === "result" || row.kind === "setup") {
      return [{ ordinal: row.ordinal, kind: row.kind }];
    }

    return [{ ...Struct.omit(row, ["next"]), at: readTime(row.at) }];
  });

  return { entries, next: rows.at(-1)?.next ?? null };
});

export const readEvent = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, ordinal, offset }: Extract<HistoryRead, { _tag: "Event" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);

  const [event] =
    yield* sql`select kind,coalesce(substring(body from ${offset + 1}::integer for ${windowSize}::integer),'') as body,
      coalesce(length(body),0) as length,${executorResult(sql)} as "resultBody"
    from history_events where owner=${reader.owner} and session=${session} and ordinal=${ordinal}`.pipe(
      Effect.flatMap(decodeBody),
    );

  if (!event) {
    return yield* new Denied();
  }

  const { resultBody, ...page } = event;
  const calls = resultBody === null ? [] : executorCalls(resultBody);

  return Array.isArrayNonEmpty(calls) ? { ...page, executorCalls: calls } : page;
});
