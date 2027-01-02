import { createHash } from "node:crypto";

import { Context, Effect, Layer, Schema, Semaphore, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { HistoryTool, ToolOutcome } from "@fleetfrog/protocol/domain/history";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { diagnostic, traceDatabase } from "../../hubTracing.ts";
import { repeatInBackground } from "../../persistence/repeatInBackground.ts";
import { catchUpSessions, type StaleSession } from "../catchUpSessions.ts";
import { prepareSkills, saveSkills } from "../insights/prepareSkills.ts";
import { prepareTurns, toolSpan } from "../insights/prepareTurns.ts";
import { skillReads, skillTools } from "../insights/skillReads.ts";
import { isoTime } from "../sessionHeader.ts";
import { readTime } from "../sessionSummary.ts";
import { activityFormats } from "./activityFormats.ts";
import { callPreparationSource, recordedOutcome } from "./callFailures.ts";
import { codexScriptOpening, failureReason } from "./failureReason.ts";
import { shellPrograms, shellTools } from "./shellPrograms.ts";

import type { StorageError } from "../../persistence/storageFailure.ts";

const Recording = Schema.Struct({
  agent: HistoryTool,
  source: Schema.String,
  covered: Schema.Int,
  startedAt: Schema.NullOr(Schema.String),
});

type Recording = typeof Recording.Type;

const decodeRecording = Schema.decodeUnknownEffect(Schema.Array(Recording));

const decodeEvents = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      ordinal: Schema.Int,
      call: Schema.String,
      name: Schema.NullOr(Schema.String),
      model: Schema.NullOr(Schema.String),
      at: Schema.NullOr(Schema.String),
      input: Schema.NullOr(Schema.String),
      command: Schema.NullOr(Schema.String),
      hasRow: Schema.Boolean,
      describedEvent: Schema.NullOr(Schema.Int),
      turn: Schema.NullOr(Schema.String),
      describedAt: Schema.NullOr(Schema.String),
      started: Schema.NullOr(Schema.String),
      ended: Schema.NullOr(Schema.String),
      background: Schema.Boolean,
      shortened: Schema.Boolean,
      outcome: Schema.NullOr(ToolOutcome),
      exitCode: Schema.NullOr(Schema.Int),
      error: Schema.NullOr(Schema.String),
      output: Schema.NullOr(Schema.String),
    }),
  ),
);

type StoredEvent = Effect.Success<ReturnType<typeof decodeEvents>>[number];

const withPrograms = (agent: HistoryTool, { command, ...event }: StoredEvent) => ({
  ...event,
  reads: event.name && command ? skillReads(agent, event.name, command) : [],
  programs: event.name === null || command === null ? [] : shellPrograms(event.name, command),
});

type CallEvent = ReturnType<typeof withPrograms>;

const mostSampled = 1000;
const mostScriptRead = 65_536;

function outputSample(sql: SqlClient.SqlClient) {
  return sql`case when e.body like ${`${codexScriptOpening}%`} then left(e.body,${mostScriptRead}::integer)
    when length(e.body)<=${2 * mostSampled}::integer then e.body
    else left(e.body,${mostSampled}::integer) || E'\n' || right(e.body,${mostSampled}::integer) end`;
}

function resultOf(events: readonly CallEvent[], call: CallEvent) {
  const [first, second] = events;

  return events.length === 2 && first === call && second?.name === null ? second : null;
}

function identityOf(agent: HistoryTool, call: string, at: string | null) {
  const { copiedCallsKeep } = activityFormats[agent];
  const keepsTime = copiedCallsKeep === "id and time";

  if (copiedCallsKeep === null || (keepsTime && at === null)) {
    return null;
  }

  return createHash("md5")
    .update(JSON.stringify([agent, call, keepsTime ? at : null]))
    .digest("hex");
}

function preparedCalls({ agent, covered, startedAt }: Recording, events: readonly CallEvent[]) {
  const sharingId = Map.groupBy(events, ({ call }) => call);
  const lastRun = new Map<string, ToolOutcome | null>();
  let latest = startedAt;

  return events.flatMap((event) => {
    const { ordinal, call, name, model, input, programs, hasRow, describedEvent } = event;
    const recordedAt = readTime(event.at) ?? event.describedAt;
    latest = recordedAt ?? latest;

    if (name === null || latest === null) {
      return [];
    }

    const result = resultOf(sharingId.get(call) ?? [], event);

    const outcome = recordedOutcome(
      { hasRow, covered, outcome: describedEvent === ordinal ? event.outcome : null },
      result?.ordinal ?? null,
    );

    const described = describedEvent === ordinal;
    const background = described && event.background;
    const start = (described && event.started) || readTime(event.at);
    const end = (described && event.ended) || readTime(result?.at ?? null);

    const span = background ? null : toolSpan(start, end);

    const run = `${name} ${input}`;
    const previous = lastRun.get(run) ?? "ok";
    lastRun.set(run, outcome);

    return [
      {
        ordinal,
        call,
        result: outcome === "ok" && event.reads.length > 0 ? result?.ordinal : undefined,
        reads: event.reads,
        shortened: described && event.shortened,
        turn: event.turn,
        span,
        background,
        identity: identityOf(agent, call, recordedAt),
        at: latest,
        model,
        tool: name,
        programs,
        outcome,
        reason:
          outcome === null || outcome === "ok"
            ? null
            : failureReason({
                outcome,
                exitCode: event.exitCode,
                error: event.error,
                programs,
                tool: name,
                output: result?.output ?? null,
              }),
        repeated: previous !== "ok",
      },
    ];
  });
}

const prepareSession = Effect.fnUntraced(function* ({ owner, session }: StaleSession) {
  const sql = yield* SqlClient.SqlClient;

  const [recording] = yield* sql`select coalesce(source_tool,'codex') as agent,
      ${callPreparationSource(sql)} as source,greatest(activity_events,previous_activity_events) as covered,
      ${isoTime(sql, sql`started_at`)} as "startedAt"
    from history_sessions where owner=${owner} and session=${session} and not purged`.pipe(
    Effect.flatMap(decodeRecording),
  );

  if (!recording) {
    return null;
  }

  const { source } = recording;

  const events = yield* sql`select e.ordinal,e.details->>'call' as call,e.details->>'name' as name,
      e.details->>'model' as model,e.details->>'at' as at,
      case when e.kind='call' then md5(e.body) end as input,
      case when e.details->>'name'=any(${[...shellTools, ...skillTools]}::text[]) then left(e.body,65536) end as command,
      a.key is not null as "hasRow",a.event as "describedEvent",a.turn,
      ${isoTime(sql, sql`coalesce(a.at,a.until)`)} as "describedAt",a.details->>'outcome' as outcome,
      ${isoTime(sql, sql`a.at`)} as started,${isoTime(sql, sql`a.until`)} as ended,
      coalesce(a.details->>'background'='true',false) as background,
      coalesce(a.details->>'shortened'='true',false) as shortened,
      a.details->'exitCode' as "exitCode",a.details->>'error' as error,
      case when e.kind='result' and a.details->>'outcome'<>'ok' then ${outputSample(sql)} end as output
    from (
      select e.ordinal,e.kind,e.body,e.details::json as details from history_events e
      join history_sessions s using(owner,session)
      where e.owner=${owner} and e.session=${session} and e.kind in ('call','result')
        and e.ordinal<s.events
    ) e left join lateral (
      select a.key,a.event,a.turn,a.at,a.until,a.details from history_activity a
      where a.owner=${owner} and a.session=${session} and a.source='log' and a.kind='tool'
        and a.key=e.details->>'call' and a.reader>0
      offset 0
    ) a on true`.stream.pipe(
    Stream.mapArrayEffect((rows) => decodeEvents(rows)),
    Stream.map((event) => withPrograms(recording.agent, event)),
    Stream.runCollect,
    Effect.map((unordered) => unordered.toSorted((a, b) => a.ordinal - b.ordinal)),
  );

  const prepared = preparedCalls(recording, events);
  const { turns, callModels, modelForSetup } = yield* prepareTurns({ owner, session }, prepared);

  const measured = prepared.map(({ span, background: _, turn: _turn, ...call }) => ({
    ...call,
    model: call.model ?? callModels.get(call.ordinal) ?? null,
    duration_ms: span ? span.end - span.start : null,
  }));

  const skills = yield* prepareSkills(
    { owner, session },
    recording,
    modelForSetup,
    measured.flatMap((call) =>
      call.result === undefined ? [] : [{ ...call, result: call.result }],
    ),
  );

  const calls = JSON.stringify(
    measured.map(
      ({ reads: _, result: _result, call: _id, shortened: _shortened, ...call }) => call,
    ),
  );

  yield* sql.withTransaction(
    Effect.gen(function* () {
      const unchanged = yield* sql`update history_sessions set calls_prepared_from=${source}
        where owner=${owner} and session=${session} and not purged and ${callPreparationSource(sql)}=${source}
        returning 1`;

      if (unchanged.length === 0) {
        return;
      }

      yield* saveSkills({ owner, session }, skills);

      if (turns.length > 0) {
        yield* sql`update history_activity a set turn_model=t.model,tool_ms=t.tool_ms,turn_usage=t.usage
          from jsonb_to_recordset(${JSON.stringify(turns)}::jsonb) t(key text,model text,tool_ms bigint,usage jsonb)
          where a.owner=${owner} and a.session=${session} and a.kind='turn' and a.source='log' and a.key=t.key
            and (a.turn_model,a.tool_ms,a.turn_usage) is distinct from (t.model,t.tool_ms,t.usage)`;
      }

      yield* sql`with current as (
          select * from jsonb_to_recordset(${calls}::jsonb) as c(ordinal integer,identity uuid,
            at timestamptz,model text,tool text,programs text[],outcome text,reason text,
            repeated boolean,duration_ms bigint)
        ), removed as (
          delete from history_tool_calls where owner=${owner} and session=${session}
            and ordinal not in (select ordinal from current)
        )
        insert into history_tool_calls as c
          (owner,session,ordinal,identity,at,model,tool,programs,outcome,reason,repeated,duration_ms)
        select ${owner},${session}::uuid,ordinal,identity,at,model,tool,programs,outcome,reason,
          repeated,duration_ms
        from current
        on conflict(owner,session,ordinal) do update
        set identity=excluded.identity,at=excluded.at,model=excluded.model,tool=excluded.tool,
          programs=excluded.programs,outcome=excluded.outcome,reason=excluded.reason,
          repeated=excluded.repeated,duration_ms=excluded.duration_ms
        where (c.identity,c.at,c.model,c.tool,c.programs,c.outcome,c.reason,c.repeated,c.duration_ms) is distinct from
          (excluded.identity,excluded.at,excluded.model,excluded.tool,excluded.programs,
            excluded.outcome,excluded.reason,excluded.repeated,excluded.duration_ms)`;
    }),
  );

  return null;
});

export class CallPreparer extends Context.Service<
  CallPreparer,
  { readonly prepareStale: Effect.Effect<void, StorageError> }
>()("fleetfrog/CallPreparer") {
  static readonly layer = Layer.effect(
    CallPreparer,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* ChangeNotices;
      const oneAtATime = yield* Semaphore.make(1);

      const prepareStale = catchUpSessions({
        isStale: (statement) =>
          statement`not purged and calls_prepared_from is distinct from ${callPreparationSource(statement)}`,
        catchUp: prepareSession,
      }).pipe(
        Effect.provideService(ChangeNotices, notices),
        Effect.provideService(SqlClient.SqlClient, sql),
        traceDatabase,
        oneAtATime.withPermits(1),
        Effect.withSpan("CallPreparer.prepareStale", diagnostic("history")),
      );

      yield* repeatInBackground(prepareStale, "Preparing tool calls to be counted");

      return CallPreparer.of({ prepareStale });
    }),
  );
}
