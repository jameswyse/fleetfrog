import { Array, Effect, Predicate, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  ConversationEntry,
  ConversationPage,
  ToolCall,
  EventBody,
  LineNumber,
  SessionOutline,
  SessionId,
  windowSize,
} from "@fleetfrog/protocol/domain/history";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { conversationTokens, sessionTotals } from "../usage/sessionTotals.ts";
import { callFailures } from "./activity/callFailures.ts";
import { readCompactions } from "./activity/readCompactions.ts";
import { callSummary } from "./callSummary.ts";
import {
  inNoLaterCopy,
  isEarlierCopy,
  recordingsOfConversation,
} from "./copies/conversationCopies.ts";
import { executorCalls, executorResult } from "./executorCalls.ts";
import { openSession } from "./openSession.ts";
import { readPromptSenders } from "./promptSenders.ts";
import {
  isoTime,
  promptBody,
  recordedAt,
  sessionHeader,
  startedSessions,
} from "./sessionHeader.ts";
import { readSaves } from "./sessionSaves.ts";
import { isFromAgent, promptExcerpt, readTime } from "./sessionSummary.ts";
import { sessionUsage } from "./sessionUsage.ts";
import { eventTime } from "./timeline/eventTime.ts";
import { promptDuring } from "./timeline/promptDuring.ts";
import { startedBeneath } from "./timeline/readStartedTotals.ts";
import { toolCounterparts } from "./toolCounterparts.ts";
import { readableBy } from "./visibleHistory.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const entriesPerPage = 200;
const maxPageBytes = 1024 * 1024;

const { repository, threadLink, startedAt, activeAt, folder, title, reply, subagent, startedBy } =
  SessionOutline.fields.session.fields;

const decodeHeaders = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      repository,
      threadLink,
      startedAt,
      activeAt,
      folder,
      title,
      reply,
      subagent,
      startedBy,
    }),
  ),
);

const decodeMoves = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      moves: SessionOutline.fields.moves,
      original: Schema.NullOr(SessionId),
      title,
    }),
  ]),
);

const recordedTime = Schema.NullOr(Schema.String);

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      at: recordedTime,
      body: Schema.String,
      outcome: Schema.NullOr(Schema.Literals(["failed", "interrupted"])),
    }),
  ),
);

const decodePromptTimes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int, at: recordedTime })),
);

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ subagents: SessionOutline.fields.subagents })]),
);

const decodeStarted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(SessionOutline.fields.started.value.fields, ["prompt"]),
      startedAt,
    }),
  ),
);

const { numbering } = SessionOutline.fields.session.fields;

const decodeStarts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ startedAt, numbering })),
);

const EarlierCopy = SessionOutline.fields.earlierCopies.value;

const decodeEarlierCopies = Schema.decodeUnknownEffect(Schema.Array(EarlierCopy));

const [Message, Call, Step, Compacted] = ConversationEntry.members;
const next = ConversationPage.fields.next;
const { call } = ToolCall.fields;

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
      Schema.Struct({ ...Step.fields, next }),
      Schema.Struct({
        ordinal: Compacted.fields.ordinal,
        kind: Compacted.fields.kind,
        at: Compacted.fields.at,
        hasSummary: Compacted.fields.hasSummary,
        next,
      }),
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
      editedLine: Schema.NullOr(LineNumber),
    }),
  ),
);

function knownTokens(usage: Effect.Success<ReturnType<typeof sessionUsage>>) {
  return usage.reported ? { known: totalTokens(usage), complete: usage.unresolved === 0 } : null;
}

const describeEarlierCopies = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const copies = yield* sql`with onlyhere as (
      select s.session,e.ordinal,e.prompt,case when e.prompt then ${promptBody(sql)} end as text
      from retained_history_sessions s join history_events e on e.owner=s.owner
        and e.session=s.session and e.ordinal=any(s.unshared)
      where s.copy_of=${session} and ${readableBy(sql, reader, "s")} and ${inNoLaterCopy(sql, reader)}
    ), placed as (
      select *,bool_or(prompt) over (partition by session) as prompted,
        row_number() over (partition by session order by ordinal) as position
      from onlyhere
    )
    select s.session,s.numbering,s.prompts,${isoTime(sql, sql`s.active_at`)} as "activeAt",
      coalesce((select json_agg(json_build_object('ordinal',p.ordinal,'text',p.text) order by p.ordinal)
        from placed p where p.session=s.session and (p.prompt or not p.prompted and p.position=1)
      ),'[]') as "onlyHere"
    from retained_history_sessions s
    where s.copy_of=${session} and ${readableBy(sql, reader, "s")}
    order by s.active_at desc nulls last,s.session`.pipe(Effect.flatMap(decodeEarlierCopies));

  return copies.map((copy) => ({
    ...copy,
    onlyHere: copy.onlyHere.map(({ ordinal, text }) => ({
      ordinal,
      text: text === null ? null : promptExcerpt(text),
    })),
  }));
});

const withTime = <Prompt extends { readonly at: string | null }>(prompts: readonly Prompt[]) =>
  prompts.map((prompt) => ({ ...prompt, at: eventTime(prompt.at) }));

const describeStarted = Effect.fnUntraced(function* (
  reader: HistoryReader,
  starters: ReadonlyArray<typeof SessionId.Type>,
  prompts: ReadonlyArray<{ readonly ordinal: number; readonly at: string | null }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const started = yield* sql`select s.session,s.title,s.tool,
      ${isoTime(sql, sql`beneath.started_at`)} as "startedAt",
      started_sessions.started
    from ${startedBeneath(sql, reader, sql`${starters}::uuid[]`)} beneath
    join retained_history_sessions s on s.owner=${reader.owner} and s.session=beneath.session
    cross join ${startedSessions(sql, reader)}
    where not ${isEarlierCopy(sql, reader, "s")}
    order by beneath.started_at nulls last,s.session`.pipe(Effect.flatMap(decodeStarted));

  const sent = withTime(prompts);

  return started.map(({ startedAt: time, ...other }) => ({
    ...other,
    prompt: promptDuring(sent, eventTime(time))?.ordinal ?? null,
  }));
});

const findStartingPrompt = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
  starter: SessionOutline["session"]["startedBy"],
) {
  if (starter === null || starter.session === null) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const [place] = yield* sql`select ${isoTime(sql, sql`beneath.started_at`)} as "startedAt",
      (select numbering from retained_history_sessions where owner=${reader.owner} and session=${starter.session})
    from ${startedBeneath(sql, reader, sql`array[${starter.session}]::uuid[]`)} beneath
    where beneath.session=${session}`.pipe(Effect.flatMap(decodeStarts));

  if (place === undefined) {
    return null;
  }

  const prompts = yield* sql`select ordinal,details::json->>'at' as at from history_events
    where owner=${reader.owner} and session=${starter.session} and prompt
    order by ordinal`.pipe(Effect.flatMap(decodePromptTimes));

  const { startedAt: time, ...current } = place;
  const prompt = promptDuring(withTime(prompts), eventTime(time));

  return prompt ? { ...current, ordinal: prompt.ordinal } : null;
});

export const readOutline = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["Outline"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = reader;
  const header = yield* openSession(reader, session);

  const [about] =
    yield* sql`select s.repository,s.thread_link as "threadLink",${sessionHeader(sql, reader)}
    from retained_history_sessions s where s.owner=${owner} and s.session=${session}`.pipe(
      Effect.flatMap(decodeHeaders),
    );

  const [{ moves, original, title: originalTitle }] =
    yield* sql`select h.moves,p.session as original,p.title
    from history_sessions h left join retained_history_sessions p
      on p.session=h.fork_of and p.tool=${header.tool} and ${readableBy(sql, reader, "p")}
      and coalesce(p.copy_of,p.session)<>coalesce(h.copy_of,h.session)
    where h.owner=${owner} and h.session=${session}`.pipe(Effect.flatMap(decodeMoves));

  const outcome =
    header.tool === "deepseek"
      ? sql`case when details->>'outcome'='interrupted' or details->>'error'='interrupted'
        then 'interrupted' when details->>'error' in ('error','model_error') then 'failed' end`
      : sql`details->>'outcome'`;

  const turns = sql`from history_activity
    where owner=${owner} and session=${session} and kind='turn' and source='log' and reader>0`;

  const eligible =
    header.tool === "kimi-code" ? sql`and (reader>=4 or details->>'outcome'='interrupted')` : sql``;

  const replies =
    header.tool === "codex"
      ? sql`select last_prompt.ordinal as event,t.outcome
        from (select event,lead(event) over (order by event) as next,key,at,until,details->>'outcome' as outcome
          ${turns}) t
        cross join lateral (
          select p.ordinal from history_events p
          where p.owner=${owner} and p.session=${session} and p.prompt
            and (p.ordinal>=t.event or (t.event is null and p.details::json->>'turn'=t.key
              and ${recordedAt(sql, "p")} between t.at and t.until))
            and (t.next is null or p.ordinal<t.next)
            and (t.until is null or ${recordedAt(sql, "p")}<=t.until)
          order by p.ordinal desc limit 1
        ) last_prompt
        where t.outcome in ('failed','interrupted')`
      : sql`select event,${outcome} as outcome
        ${turns} and event is not null and details->>'outcome' in ('failed','interrupted') ${eligible}`;

  const recorded =
    yield* sql`select e.ordinal,e.details::json->>'at' as at,${promptBody(sql)} as body,t.outcome
    from history_events e left join (
      select event,min(outcome) as outcome from (${replies}) failed
      group by event having count(distinct outcome)=1
    ) t on t.event=e.ordinal
    where e.owner=${owner} and e.session=${session} and e.prompt
    order by e.ordinal`.pipe(Effect.flatMap(decodePrompts));

  const isSubagent = about.startedBy?.kind === "subagent";

  const senders = yield* readPromptSenders(reader, recorded);

  const prompts = recorded.flatMap(({ ordinal, at, body, outcome: replyOutcome }) => {
    const text = promptExcerpt(body);
    const fromAgent = isSubagent || isFromAgent(body);
    const sender = senders.get(ordinal);

    return text === null
      ? []
      : [
          {
            ordinal,
            at: readTime(at),
            fromAgent,
            ...(sender && { sender }),
            ...(replyOutcome && { replyOutcome }),
            text,
          },
        ];
  });

  const recordings = yield* recordingsOfConversation(reader, session);

  const [{ subagents }] = yield* sql`select count(*)::integer as subagents
    from retained_history_sessions s
    where ${readableBy(sql, reader, "s")} and s.parent=any(${recordings}::uuid[])`.pipe(
    Effect.flatMap(decodeCount),
  );

  const earlierCopies = yield* describeEarlierCopies(reader, session);
  const covered = [session, ...earlierCopies.map((copy) => copy.session)];

  const { events, activityVersion, counted, cost } = yield* sessionTotals(reader, recordings);

  const tokens =
    recordings.length === 1
      ? knownTokens(yield* sessionUsage(owner, session))
      : yield* conversationTokens(owner, recordings);

  return {
    session: { ...header, ...about },
    ...(original && { forkedFrom: { session: original, title: originalTitle } }),
    moves,
    tokens,
    cost,
    prompts,
    started: header.started === 0 ? [] : yield* describeStarted(reader, covered, recorded),
    startingPrompt: yield* findStartingPrompt(reader, session, about.startedBy),
    saves: yield* readSaves(reader, session),
    subagents,
    otherCopies: recordings.length - 1,
    earlierCopies,
    eventsWithSubagents: events,
    activityVersion,
    counted,
  };
});

export const readConversationPage = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input:
    | HistoryRead["Conversation"]
    | { session: typeof SessionId.Type; through: number | "latest" },
  mobile = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = reader;
  const { session } = input;
  const header = yield* openSession(reader, session);
  const backwards = "through" in input;
  const order = backwards ? sql`desc` : sql`asc`;

  const range = !backwards
    ? sql`e.ordinal>=${input.from}`
    : input.through === "latest"
      ? sql`true`
      : sql`e.ordinal<=${input.through}`;

  const body = mobile
    ? sql`case when e.kind='user' then ${promptBody(sql, windowSize)} else left(e.body,${windowSize}::integer) end`
    : sql`left(e.body,${windowSize}::integer)`;

  const compactions = (yield* readCompactions(owner, [session])).get(session);
  const compacted = [...(compactions?.keys() ?? [])];

  const included = mobile
    ? sql`(e.kind in ('assistant','call') or (e.kind='user' and e.prompt))
      and not (e.ordinal=any(${compacted}::integer[]))`
    : sql`(e.kind in ('user','assistant','developer','system','call','result','compaction')
      or e.ordinal=any(${compacted}::integer[]))`;

  const rows = yield* sql`with entries as (
      select e.ordinal,case when e.ordinal=any(${compacted}::integer[])
          then 'compaction' when e.kind in ('developer','system') or e.kind='user' and not e.prompt
          then 'setup' else e.kind end as kind,
        e.details::json->>'at' as at,
        e.details::json->>'model' as model,e.details::json->>'name' as name,
        e.details::json->>'call' as call,
        case when e.kind in ('user','assistant') then ${body} end as text,
        case when e.kind in ('user','assistant') then length(e.body) end as length,
        case when e.kind='call' then ${callSummary(sql)} end as summary,
        e.body is not null as "hasSummary"
      from history_events e where e.owner=${owner} and e.session=${session} and ${range}
        and ${included}
      order by e.ordinal ${order} limit ${entriesPerPage + 1}
    ), measured as (
      select *,row_number() over (order by ordinal ${order}) as position,
        lead(ordinal) over (order by ordinal ${order}) as next,
        coalesce(sum(octet_length(text)) over (order by ordinal ${order}
          rows between unbounded preceding and 1 preceding),0) as preceding_bytes
      from entries
    )
    select ordinal,kind,at,model,name,call,text,length,summary,"hasSummary",next from measured
    where position<=${entriesPerPage} and preceding_bytes<${maxPageBytes}
    order by ordinal`.pipe(Effect.flatMap(decodeEntries));

  const calls = rows.filter((row) => row.kind === "call");
  const counterpart = yield* toolCounterparts(owner, session, calls);

  const withResult = (row: (typeof calls)[number]) => {
    const result = counterpart(row);

    return { call: row.call, result: Predicate.isNumber(result) ? result : null };
  };

  const failureOf = yield* callFailures(owner, session, calls.map(withResult));

  const entries = rows.map((row): ConversationEntry => {
    switch (row.kind) {
      case "user":
      case "assistant":
        return { ...Struct.omit(row, ["next"]), at: readTime(row.at) };

      case "call": {
        const { ordinal, kind, name, summary } = row;
        const called = withResult(row);

        return { ordinal, kind, name, summary, result: called.result, failure: failureOf(called) };
      }

      case "setup":
      case "result":
        return { ordinal: row.ordinal, kind: row.kind };
      case "compaction":
        return {
          ...Struct.omit(row, ["next"]),
          at: readTime(row.at),
          ...compactions?.get(row.ordinal),
        };

      default: {
        const _exhaustive: never = row;

        return _exhaustive;
      }
    }
  });

  return { header, page: { entries, next: (backwards ? rows.at(0) : rows.at(-1))?.next ?? null } };
});

export const readConversation = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: HistoryRead["Conversation"],
) {
  return (yield* readConversationPage(reader, input)).page;
});

export const readEvent = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, ordinal, offset, size = windowSize }: HistoryRead["Event"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);

  const [event] =
    yield* sql`select kind,coalesce(substring(body from ${offset + 1}::integer for ${size}::integer),'') as body,
      coalesce(length(body),0) as length,${executorResult(sql)} as "resultBody",
      (select (a.details->'files'->0->>'line')::float8 from history_activity a
        where a.owner=e.owner and a.session=e.session and a.source='log' and a.kind='tool'
          and a.key=e.details::json->>'call' and a.event=e.ordinal and a.reader>0
          and jsonb_array_length(a.details->'files')=1) as "editedLine"
    from history_events e where owner=${reader.owner} and session=${session} and ordinal=${ordinal}`.pipe(
      Effect.flatMap(decodeBody),
    );

  if (!event) {
    return yield* new Denied();
  }

  const { resultBody, editedLine, ...page } = event;
  const calls = resultBody === null ? [] : executorCalls(resultBody);

  return {
    ...page,
    ...(Array.isArrayNonEmpty(calls) && { executorCalls: calls }),
    ...(editedLine !== null && { editedLine }),
  };
});
