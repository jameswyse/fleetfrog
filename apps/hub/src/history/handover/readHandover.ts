import { Effect, Predicate, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { ToolCall } from "@fleetfrog/protocol/domain/history";
import { SessionHandover } from "@fleetfrog/protocol/domain/sessionHandover";

import { callFailures } from "../activity/callFailures.ts";
import { callSummary } from "../callSummary.ts";
import { openSession } from "../openSession.ts";
import { isoTime } from "../sessionHeader.ts";
import { readSaves } from "../sessionSaves.ts";
import { readRequest, readTime } from "../sessionSummary.ts";
import { toolCounterparts } from "../toolCounterparts.ts";

import type { HistoryRead, SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { HistoryReader } from "../visibleHistory.ts";

const goalLength = 4000;
const laterPromptLength = 1000;
const laterPromptsLength = 12_000;
const replyLength = 3000;
const lastCalls = 8;
const mostEdited = 40;
const mostOrdinals = 10;
const mostRead = 131_072;

const decodeAbout = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct(Struct.pick(SessionHandover.fields, ["folder", "activeAt"]))]),
);

const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      at: Schema.NullOr(Schema.String),
      body: Schema.String,
    }),
  ),
);

const decodeCalls = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      name: ToolCall.fields.name,
      call: ToolCall.fields.call,
      kind: ToolCall.fields.kind,
      summary: Schema.String,
    }),
  ),
);

const decodeEdited = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...SessionHandover.fields.edited.value.fields, total: Schema.Int })),
);

type Message = Effect.Success<ReturnType<typeof decodeMessages>>[number];

function quote({ ordinal, at }: Message, text: string, length: number) {
  const cut = text.length > length;

  return {
    ordinal,
    at: readTime(at),
    text: cut ? text.slice(0, length).toWellFormed() : text,
    ...(cut && { cut }),
  };
}

function newestWithin<Entry extends { readonly text: string }>(
  entries: readonly Entry[],
  most: number,
) {
  let length = 0;

  const first = entries.findLastIndex(({ text }) => {
    length += text.length;

    return length > most;
  });

  return entries.slice(first + 1);
}

const readPrompts = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const messages = yield* sql`select ordinal,details::json->>'at' as at,
      left(body,${mostRead}::integer) as body from history_events
    where owner=${owner} and session=${session} and prompt
    order by ordinal`.pipe(Effect.flatMap(decodeMessages));

  const asked = messages.flatMap((message) => {
    const text = readRequest(message.body).text.trim();

    return text === "" ? [] : [{ message, text }];
  });

  const [goal, ...later] = asked;

  return {
    promptCount: asked.length,
    prompts: goal
      ? [
          quote(goal.message, goal.text, goalLength),
          ...newestWithin(
            later.map(({ message, text }) => quote(message, text, laterPromptLength)),
            laterPromptsLength,
          ),
        ]
      : [],
  };
});

const readLastReply = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [reply] = yield* sql`select ordinal,details::json->>'at' as at,
      left(body,${replyLength + 1}::integer) as body from history_events
    where owner=${owner} and session=${session} and kind='assistant' and body ~ '[^[:space:]]'
    order by ordinal desc limit 1`.pipe(Effect.flatMap(decodeMessages));

  return reply ? quote(reply, reply.body, replyLength) : null;
});

const readLastCalls = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const calls = yield* sql`select ordinal,kind,details::json->>'name' as name,
      details::json->>'call' as call,coalesce(${callSummary(sql)},'') as summary
    from history_events e where owner=${owner} and session=${session} and kind='call'
    order by ordinal desc limit ${lastCalls}`.pipe(Effect.flatMap(decodeCalls));

  const counterpart = yield* toolCounterparts(owner, session, calls);

  const withResult = (call: (typeof calls)[number]) => {
    const result = counterpart(call);

    return { call: call.call, result: Predicate.isNumber(result) ? result : null };
  };

  const failureOf = yield* callFailures(owner, session, calls.map(withResult));

  return calls.toReversed().map((call) => {
    const failure = failureOf(withResult(call));

    return { ...Struct.omit(call, ["call", "kind"]), ...(failure && { failure }) };
  });
});

const readEdited = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with edits as (
      select file->>'path' as path,a.key,coalesce(e.ordinal,a.event) as ordinal
      from history_activity a cross join lateral jsonb_array_elements(a.details->'files') file
      left join history_events e on e.owner=a.owner and e.session=a.session and e.kind='call'
        and e.details::json->>'call'=coalesce(a.call,a.key)
      where a.owner=${owner} and a.session=${session} and a.kind='tool' and a.details ? 'files'
        and coalesce(a.details->>'outcome','ok')='ok'
    )
    select path,count(distinct key)::integer as edits,count(*) over ()::integer as total,
      coalesce((array_agg(distinct ordinal order by ordinal desc)
        filter (where ordinal is not null))[1:${mostOrdinals}::integer],'{}') as ordinals
    from edits group by path
    order by max(ordinal) desc nulls last,path limit ${mostEdited}`.pipe(
    Effect.flatMap(decodeEdited),
  );
});

export const readHandover = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["Handover"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = reader;
  const header = yield* openSession(reader, session);

  const [about] = yield* sql`select folder,${isoTime(sql, sql`active_at`)} as "activeAt"
    from retained_history_sessions where owner=${owner} and session=${session}`.pipe(
    Effect.flatMap(decodeAbout),
  );

  const edited = yield* readEdited(owner, session);

  return {
    session: Struct.omit(header, ["startedTools"]),
    ...about,
    ...(yield* readPrompts(owner, session)),
    lastReply: yield* readLastReply(owner, session),
    lastCalls: yield* readLastCalls(owner, session),
    editedCount: edited[0]?.total ?? 0,
    edited: edited.map(Struct.omit(["total"])),
    saves: yield* readSaves(reader, session),
  };
});
