import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ToolOutcome } from "@fleetfrog/protocol/domain/history";

import { failureSample, toolFailure } from "../toolFailure.ts";

import type { SessionId, ToolFailure } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

interface Call {
  readonly session: typeof SessionId.Type;
  readonly call: string;
  readonly result: number | null;
}

const decodeRecords = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: Schema.String,
      call: Schema.String,
      covered: Schema.Int,
      hasRow: Schema.Boolean,
      event: Schema.NullOr(Schema.Int),
      end: Schema.NullOr(Schema.Int),
      durationMs: Schema.NullOr(Schema.Int),
      outcome: Schema.NullOr(ToolOutcome),
      exitCode: Schema.NullOr(Schema.Int),
    }),
  ),
);

type CallRecord = Effect.Success<ReturnType<typeof decodeRecords>>[number];

function nameOf({ session, call }: { readonly session: string; readonly call: string }) {
  return `${session} ${call}`;
}

export function recordedOutcome(
  record: Pick<CallRecord, "hasRow" | "outcome" | "covered"> | undefined,
  result: number | null,
) {
  if (record === undefined || record.hasRow) {
    return record?.outcome ?? null;
  }

  return result !== null && result < record.covered ? "ok" : null;
}

export function callPreparationSource(sql: SqlClient.SqlClient) {
  return sql`(chain || '/' || activity_events::text || '/' || activity_chain)`;
}

export const recordedFailures = Effect.fnUntraced(function* (
  owner: UserId,
  calls: readonly Pick<Call, "session" | "call">[],
) {
  const sql = yield* SqlClient.SqlClient;

  const records = Array.isReadonlyArrayNonEmpty(calls)
    ? yield* sql`select c.session,c.call,greatest(s.activity_events,s.previous_activity_events) as covered,
          a.key is not null as "hasRow",a.event,
          case when s.source_tool='pi' then (extract(epoch from a.until)*1000)::float8 end as "end",
          case when a.event is not null then a.details->>'outcome' end as outcome,
          case when a.details->>'outcome'='timed-out' then
            coalesce(measured.duration_ms::float8,
              case when a.until>=a.at then floor(extract(epoch from a.until-a.at)*1000)::float8 end)
          end as "durationMs",
          a.details->'exitCode' as "exitCode"
        from jsonb_to_recordset(${JSON.stringify(calls.map(({ session, call }) => ({ session, call })))}::jsonb)
          as c(session uuid,call text)
        join history_sessions s on s.owner=${owner} and s.session=c.session
        left join history_activity a on a.owner=${owner} and a.session=c.session and a.source='log'
          and a.kind='tool' and a.key=c.call and a.reader>0
        left join history_tool_calls measured on measured.owner=a.owner and measured.session=a.session
          and measured.ordinal=a.event and measured.outcome='timed-out'
          and a.details->>'outcome'='timed-out' and s.calls_prepared_from=${callPreparationSource(sql)}`.pipe(
        Effect.flatMap(decodeRecords),
      )
    : [];

  const recorded = new Map(records.map((record) => [nameOf(record), record]));

  return {
    endOf: (session: string, call: string, ordinal: number) => {
      const record = recorded.get(nameOf({ session, call }));

      return record?.event === ordinal ? record.end : null;
    },
    isKnown: (call: Call) => recordedOutcome(recorded.get(nameOf(call)), call.result) !== null,
    failureOf: (call: Call, guess: ToolFailure | null): ToolFailure | null => {
      const record = recorded.get(nameOf(call));
      const outcome = recordedOutcome(record, call.result);

      if (outcome === null) {
        return guess;
      }

      return outcome === "ok"
        ? null
        : {
            outcome,
            exitCode: record?.exitCode ?? null,
            recorded: true,
            ...(typeof record?.durationMs === "number" && { durationMs: record.durationMs }),
          };
    },
  };
});

const decodeSamples = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int, sample: Schema.String })),
);

export const callFailures = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  calls: readonly { readonly call: string; readonly result: number | null }[],
) {
  const sql = yield* SqlClient.SqlClient;

  const { isKnown, failureOf } = yield* recordedFailures(
    owner,
    calls.map(({ call }) => ({ session, call })),
  );

  const unknown = calls.flatMap(({ call, result }) =>
    result === null || isKnown({ session, call, result }) ? [] : [result],
  );

  const samples = Array.isArrayNonEmpty(unknown)
    ? yield* sql`select e.ordinal,${failureSample(sql)} as sample from history_events e
        where e.owner=${owner} and e.session=${session} and ${sql.in("e.ordinal", unknown)}`.pipe(
        Effect.flatMap(decodeSamples),
      )
    : [];

  const guesses = new Map(samples.map(({ ordinal, sample }) => [ordinal, toolFailure(sample)]));

  return ({ call, result }: { readonly call: string; readonly result: number | null }) =>
    failureOf({ session, call, result }, result === null ? null : (guesses.get(result) ?? null));
});
