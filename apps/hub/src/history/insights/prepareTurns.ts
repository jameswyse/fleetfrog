import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Usage } from "@fleetfrog/protocol/domain/history";

import { modelResponses } from "../../usage/modelResponses.ts";
import { totalsBy } from "../../usage/usageTotals.ts";
import { isoTime } from "../sessionHeader.ts";
import { readTime } from "../sessionSummary.ts";
import { promptEvents } from "../usageFormats.ts";

import type { StaleSession } from "../catchUpSessions.ts";

const decodeTimings = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["turn", "tool"]),
      key: Schema.String,
      event: Schema.NullOr(Schema.Int),
      at: Schema.NullOr(Schema.String),
      until: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeEvents = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      kind: Schema.Literals(["user", "assistant", "call", "usage", "context"]),
      prompt: Schema.Boolean,
      at: Schema.NullOr(Schema.String),
      model: Schema.NullOr(Schema.String),
      usage: Schema.NullOr(Schema.fromJsonString(Usage)),
    }),
  ),
);

export function toolSpan(start: string | null, end: string | null) {
  return start && end && end >= start ? { start: Date.parse(start), end: Date.parse(end) } : null;
}

interface TimedCall {
  readonly span: ReturnType<typeof toolSpan>;
  readonly background: boolean;
}

function toolTime(at: string | null, until: string | null, calls: readonly TimedCall[]) {
  if (!at || !until || until <= at) {
    return null;
  }

  const start = Date.parse(at);
  const end = Date.parse(until);
  const spans = [];

  for (const { span, background } of calls) {
    if (background) {
      continue;
    }

    if (!span || span.start > end || span.end < start) {
      return null;
    }

    spans.push(span);
  }

  let through = start;
  let elapsed = 0;

  for (const span of spans.toSorted((a, b) => a.start - b.start)) {
    const stop = Math.min(end, span.end);
    elapsed += Math.max(0, stop - Math.max(through, span.start));
    through = Math.max(through, stop);
  }

  return elapsed;
}

export const prepareTurns = Effect.fnUntraced(function* (
  { owner, session }: StaleSession,
  calls: readonly (TimedCall & { readonly ordinal: number; readonly turn: string | null })[],
) {
  const sql = yield* SqlClient.SqlClient;

  const timings =
    yield* sql`select kind,case when kind='turn' then key else turn end as key,event,${isoTime(sql, sql`at`)} as at,${isoTime(sql, sql`until`)} as until
    from history_activity where owner=${owner} and session=${session} and source='log'
      and reader>0 and (kind='turn' or (kind='tool' and event is null and turn is not null and call is null
        and at is not null and until is not null and details->>'background' is distinct from 'true')) order by event`.pipe(
      Effect.flatMap(decodeTimings),
    );

  const turns = timings.filter((entry) => entry.kind === "turn");

  const callModels = new Map<number, string>();
  const windows: { start: number; end: number; model: string }[] = [];

  const modelForSetup = (ordinal: number) =>
    windows.find(({ start, end }) => start <= ordinal && ordinal < end)?.model ?? null;

  if (turns.length === 0) {
    return { turns: [], callModels, modelForSetup };
  }

  const standalone = Map.groupBy(
    timings.filter((entry) => entry.kind === "tool"),
    (entry) => entry.key,
  );

  const events =
    yield* sql`select e.ordinal,e.kind,e.prompt,e.details::json->>'at' as at,e.details::json->>'model' as model,
      case when e.kind='usage' then e.details end as usage
    from ${promptEvents(sql)} where e.owner=${owner} and e.session=${session} and e.ordinal<s.events
      and e.kind in ('user','assistant','call','usage','context')
    order by e.ordinal`.pipe(Effect.flatMap(decodeEvents));

  const reports = events.flatMap(({ ordinal, usage }) => (usage ? [{ ordinal, usage }] : []));
  const { responses, unusable } = modelResponses(reports.map(({ usage }) => usage));
  const responseOrdinal = (index: number) => reports[index]?.ordinal ?? -1;

  const counted = responses.map((response) => ({
    ...response,
    ordinal: responseOrdinal(response.reports[0] ?? -1),
  }));

  const incomplete = new Set(unusable.map(responseOrdinal));

  const within = <T extends { readonly ordinal: number }>(values: readonly T[]) => {
    let i = 0;

    return (from: number, to: number) => {
      while (i < values.length && (values[i]?.ordinal ?? -1) < from) {
        i++;
      }

      const start = i;

      while (i < values.length && (values[i]?.ordinal ?? -1) < to) {
        i++;
      }

      return values.slice(start, i);
    };
  };

  const eventsOf = within(events);
  const callsOf = within(calls);
  const responsesOf = within(counted);

  const prepared = turns.map(({ key, event, at, until }, index) => {
    if (event === null) {
      return { key, model: null, tool_ms: null, usage: null };
    }

    const boundary = turns[index + 1]?.event ?? Infinity;
    const window = eventsOf(event, boundary);

    const following =
      until === null
        ? -1
        : window.findIndex((step) => {
            const time = readTime(step.at);

            return (
              time !== null &&
              (time > until || (step.ordinal > event && step.kind === "user" && time === until))
            );
          });

    const steps = following < 0 ? window : window.slice(0, following);
    const next = window[following]?.ordinal ?? boundary;
    const used = responsesOf(event, next);
    const models = new Set(steps.flatMap(({ model }) => (model === null ? [] : [model])));
    const [only] = models;
    const model = models.size === 1 ? only : null;
    const prompts = steps.filter((step) => step.prompt);
    const prompt = prompts[0];

    const priced =
      model &&
      prompt &&
      prompts.length === 1 &&
      used.length > 0 &&
      !steps.some((step) => incomplete.has(step.ordinal)) &&
      used.every(
        (response) =>
          response.model === model &&
          response.ordinal >= prompt.ordinal &&
          response.reports.every((report) => responseOrdinal(report) < next),
      );

    const measured = callsOf(event, next);
    const replies = steps.filter((step) => step.kind === "assistant" || step.kind === "usage");

    if (model && replies.length > 0 && replies.every((reply) => reply.model === model)) {
      windows.push({ start: event, end: next, model });

      for (const call of measured) {
        if (call.turn === null || call.turn === key) {
          callModels.set(call.ordinal, model);
        }
      }
    }

    const extra = standalone.get(key)?.map((tool) => ({
      span: toolSpan(tool.at, tool.until),
      background: false,
    }));

    return {
      key,
      model,
      tool_ms: toolTime(at, until, extra ? [...measured, ...extra] : measured),
      usage: priced ? totalsBy(used, () => 0) : null,
    };
  });

  return { turns: prepared, callModels, modelForSetup };
});
