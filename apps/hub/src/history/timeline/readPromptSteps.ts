import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { responseCosts } from "../../usage/responseCosts.ts";
import { responseKeys } from "../../usage/usageCounter.ts";
import { recordedFailures } from "../activity/callFailures.ts";
import { readCompactions } from "../activity/readCompactions.ts";
import { callSummary } from "../callSummary.ts";
import { excerptLength } from "../sessionSummary.ts";
import { failureSample } from "../toolFailure.ts";
import { promptEvents } from "../usageFormats.ts";
import { buildSteps } from "./buildSteps.ts";
import { delayed, eventTime, formatTime, later, offsetFrom } from "./eventTime.ts";
import { placeFamily } from "./placeFamily.ts";
import { promptOf, runsWithWork } from "./placeRuns.ts";
import { readPromptMachineUsage } from "./readPromptMachineUsage.ts";
import {
  addCosts,
  addRuns,
  costOf,
  responsesCountedHere,
  totalsWithSubagents,
} from "./runTotals.ts";

import type { HistoryRead, PromptSteps, TimelineRun } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { HistoryReader } from "../visibleHistory.ts";
import type { ReportedResponse } from "./buildSteps.ts";
import type { PlacedResponse } from "./placeFamily.ts";
import type { Run } from "./placeRuns.ts";
import type { RunTotal } from "./runTotals.ts";

const replySample = 8 * excerptLength;

const event = { run: Schema.Int, ordinal: Schema.Int, at: Schema.NullOr(Schema.String) };
const model = Schema.NullOr(Schema.String);

const decodeEvents = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...event,
        kind: Schema.Literals(["user", "developer", "system", "compaction", "gap"]),
      }),
      Schema.Struct({
        ...event,
        kind: Schema.Literal("usage"),
        model,
        claimsLaterCalls: Schema.Boolean,
      }),
      Schema.Struct({
        ...event,
        kind: Schema.Literal("assistant"),
        model,
        text: Schema.String,
      }),
      Schema.Struct({
        ...event,
        kind: Schema.Literal("call"),
        model,
        call: Schema.String,
        name: Schema.String,
        summary: Schema.String,
      }),
      Schema.Struct({
        ...event,
        kind: Schema.Literal("result"),
        call: Schema.String,
        text: Schema.String,
      }),
    ]),
  ),
);

const messages = new Set(["user", "developer", "system", "compaction", "gap"]);
const unpriced = { known: null, complete: false };

const readEvents = Effect.fnUntraced(function* (owner: UserId, runs: readonly Run[]) {
  const sql = yield* SqlClient.SqlClient;

  const spans = JSON.stringify(
    runs.map(({ session, from, to }, run) => ({ run, session, from, to })),
  );

  const events = yield* sql`select r.run,e.ordinal,e.kind,e.details::json->>'at' as at,
      e.details::json->>'model' as model,e.details::json->>'name' as name,
      e.details::json->>'call' as call,e.details::json->'response' is not null as "claimsLaterCalls",
      case e.kind when 'assistant' then left(e.body,${replySample}::integer)
        when 'result' then ${failureSample(sql)} end as text,
      case when e.kind='call' then ${callSummary(sql)} end as summary
    from jsonb_to_recordset(${spans}::jsonb) as r(run integer,session uuid,"from" integer,"to" integer)
    join ${promptEvents(sql)} on e.owner=${owner} and e.session=r.session
      and e.ordinal>=r."from" and e.ordinal<r."to"
    where e.kind in ('user','developer','system','assistant','call','result','usage','compaction','gap')
    order by r.run,e.ordinal`.pipe(Effect.flatMap(decodeEvents));

  const { failureOf, endOf } = yield* recordedFailures(
    owner,
    events.flatMap((recorded) => {
      const session = runs[recorded.run]?.session;

      return recorded.kind === "call" && session ? [{ session, call: recorded.call }] : [];
    }),
  );

  const compactions = yield* readCompactions(owner, [
    ...new Set(runs.map(({ session }) => session)),
  ]);

  const eventsByRun = Map.groupBy(
    events.map((recorded) => ({ ...recorded, at: eventTime(recorded.at) })),
    ({ run }) => runs[run],
  );

  return { eventsByRun, failureOf, endOf, compactions };
});

const priceResponses = Effect.fnUntraced(function* (
  owner: UserId,
  responses: readonly PlacedResponse[],
) {
  const keys = responses.flatMap(responseKeys);
  const counted = [...(yield* responsesCountedHere(owner, responses, keys))];
  const position = new Map(counted.map((response, index) => [response, index]));
  const costs = yield* responseCosts(counted, (response) => position.get(response) ?? 0);

  const priced = new Map(
    counted.map((response, index) => [
      response.key,
      { reported: response, cost: costs.get(index) ?? unpriced },
    ]),
  );

  return responses.map((response) => ({
    response,
    ...(priced.get(response.key) ?? { reported: response, cost: "elsewhere" as const }),
  }));
});

type PricedResponse = Effect.Success<ReturnType<typeof priceResponses>>[number];

function reportedResponse({ response, reported, cost }: PricedResponse): ReportedResponse {
  const { reply } = response;
  const { model: name, input, cacheRead, cacheWrite, output } = reported;
  const cached = cacheRead ?? 0;

  return {
    reply,
    model: name,
    tokens: { input: input + cached + cacheWrite, cached, output },
    cost,
  };
}

function responsesByEvent(priced: readonly PricedResponse[]) {
  return new Map(
    priced.flatMap((item) => {
      const reported = reportedResponse(item);

      return item.response.ordinals.map((ordinal) => [ordinal, reported] as const);
    }),
  );
}

export const readPromptSteps = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, at }: HistoryRead["PromptSteps"],
) {
  const { owner } = reader;
  const family = yield* placeFamily(reader, session, at);
  const prompt = family.prompts.findLast(({ from }) => from <= at) ?? family.prompts[0];
  const during = family.runs.filter((run) => promptOf(run) === prompt);
  const placed = new Set(during);
  const { eventsByRun: events, failureOf, endOf, compactions } = yield* readEvents(owner, during);

  const responses = Map.groupBy(
    yield* priceResponses(
      owner,
      family.responses.filter(({ run }) => placed.has(run)),
    ),
    ({ response }) => response.run,
  );

  const steps = new Map(
    during.map((run) => [
      run,
      buildSteps(events.get(run) ?? [], responsesByEvent(responses.get(run) ?? []), {
        startedAt: run.at,
        origin: delayed(prompt.at, -run.copyDelay),
        endOf: (call, ordinal) => endOf(run.session, call, ordinal),
        failureOf: (call, result, guess) =>
          failureOf({ session: run.session, call, result }, guess),
        compactionAt: (ordinal) => compactions.get(run.session)?.get(ordinal),
      }),
    ]),
  );

  const working = runsWithWork(
    during,
    (run) => family.reported.has(run) || steps.get(run)?.length !== 0,
  );

  const ownTotal = (run: Run): RunTotal => {
    const ends = (events.get(run) ?? []).flatMap(({ kind, at: end }) =>
      messages.has(kind) || end === null ? [] : [end],
    );

    const cost = addCosts(
      (responses.get(run) ?? []).flatMap(({ response, reported, cost: spent }) =>
        spent === "elsewhere" || reported !== response ? [] : [spent],
      ),
    );

    return {
      end: delayed(ends.reduce<number | null>(later, null), run.copyDelay),
      known: cost.known,
      complete: cost.complete && family.isSettled(run),
    };
  };

  const totals = totalsWithSubagents(working, ownTotal, addRuns);

  const position = new Map(working.map((run, index) => [run, index]));

  const timelineRun = (run: Run): TimelineRun => {
    const total = totals.get(run);

    return {
      session: run.session,
      ordinal: run.from,
      parent: (run.host && position.get(run.host)) ?? null,
      title: family.titles.get(run.session) ?? null,
      start: offsetFrom(prompt.at, delayed(run.at, run.copyDelay)),
      end: offsetFrom(prompt.at, total?.end ?? null),
      cost: costOf(total),
      ownCost: costOf(ownTotal(run)),
      steps: steps.get(run) ?? [],
    };
  };

  const main = timelineRun(prompt);
  const machineUsage = yield* readPromptMachineUsage(family.machine, prompt.at, main.end);

  return {
    ...(machineUsage && { machineUsage }),
    ...(family.numbering !== undefined && { numbering: family.numbering }),
    startedAt: formatTime(prompt.at),
    runs: [main, ...working.filter((run) => run !== prompt).map(timelineRun)],
  } satisfies PromptSteps;
});
