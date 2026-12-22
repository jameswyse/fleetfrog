import { promptStep } from "./prices.ts";

import type { Counts, Speed, Usage } from "@fleetfrog/protocol/domain/history";

export interface ModelResponse {
  readonly key: string | null;
  readonly at: string | null;
  readonly model: string | null;
  readonly speed: Speed | null;
  readonly promptOver: number;
  readonly input: number;
  readonly cacheRead: number | null;
  readonly cacheWrite: number;
  readonly cacheWriteHour: number;
  readonly output: number;
  readonly reasoning: number | null;
  readonly reports: readonly number[];
}

type ClaudeCounts = NonNullable<Usage["claude"]>;

function highest(left: number | null, right: number | null) {
  return left === null || right === null ? (left ?? right) : Math.max(left, right);
}

function claudeResponses(reports: readonly Usage[]) {
  const merged = new Map<
    string,
    {
      report: Pick<ModelResponse, "at" | "model" | "speed">;
      counts: ClaudeCounts;
      reports: readonly number[];
    }
  >();

  const unusable: number[] = [];

  for (const [index, { at, model, speed = null, request, claude }] of reports.entries()) {
    if (!claude || (claude.message === null && request === null)) {
      unusable.push(index);
      continue;
    }

    const key = JSON.stringify([claude.message, request, claude.advisor ?? null]);
    const prior = merged.get(key);

    merged.set(key, {
      report: prior
        ? {
            at: prior.report.at,
            model: prior.report.model ?? model,
            speed: prior.report.speed ?? speed,
          }
        : { at, model, speed },
      counts: prior
        ? {
            ...claude,
            uncached: highest(claude.uncached, prior.counts.uncached),
            cached: highest(claude.cached, prior.counts.cached),
            cacheWrite: highest(claude.cacheWrite, prior.counts.cacheWrite),
            cacheWriteHour: highest(
              claude.cacheWriteHour ?? null,
              prior.counts.cacheWriteHour ?? null,
            ),
            output: highest(claude.output, prior.counts.output),
            reasoning: highest(claude.reasoning, prior.counts.reasoning),
          }
        : claude,
      reports: [...(prior?.reports ?? []), index],
    });
  }

  const responses: ModelResponse[] = [];

  for (const [key, { report, counts, reports: merges }] of merged) {
    const { uncached, cached, output, reasoning } = counts;
    const cacheWrite = counts.cacheWrite ?? 0;

    if (uncached === null || output === null) {
      unusable.push(...merges);
      continue;
    }

    const prompt = uncached + (cached ?? 0) + cacheWrite;

    if (prompt === 0 && output === 0) {
      continue;
    }

    responses.push({
      key,
      ...report,
      promptOver: promptStep(prompt),
      input: uncached,
      cacheRead: cached,
      cacheWrite,
      cacheWriteHour: Math.min(cacheWrite, counts.cacheWriteHour ?? 0),
      output,
      reasoning,
      reports: merges,
    });
  }

  return { responses, unusable };
}

function rise(after: number | null, before: number | null) {
  return after === null ? null : Math.max(0, after - (before ?? 0));
}

function chargeFor({ last, total }: { last: Counts | null; total: Counts }, prior: Counts | null) {
  if (prior === null || total.input < prior.input || total.output < prior.output) {
    return last ?? total;
  }

  return {
    input: total.input - prior.input,
    output: total.output - prior.output,
    cached: rise(total.cached, prior.cached),
    cacheWrite: rise(total.cacheWrite ?? null, prior.cacheWrite ?? null),
    reasoning: rise(total.reasoning, prior.reasoning),
  };
}

function codexResponses(reports: readonly Usage[]) {
  const responses: ModelResponse[] = [];
  const seen = new Set<string>();
  const unusable: number[] = [];
  let prior: Counts | null = null;

  for (const [index, { at, model, speed = null, turn, last, total }] of reports.entries()) {
    if (total === null) {
      unusable.push(index);
      continue;
    }

    const key = turn === null ? null : JSON.stringify([turn, total.input, total.output]);

    if (key !== null) {
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
    }

    const charge = chargeFor({ last, total }, prior);
    prior = total;

    if (charge.input === 0 && charge.output === 0) {
      continue;
    }

    const alone = last?.input === charge.input && last.output === charge.output;
    const cacheWrite = charge.cacheWrite ?? 0;

    responses.push({
      key,
      at,
      model: alone ? model : null,
      speed: alone ? speed : null,
      promptOver: alone ? promptStep(charge.input) : 0,
      input: Math.max(0, charge.input - (charge.cached ?? 0) - cacheWrite),
      cacheRead: charge.cached,
      cacheWrite,
      cacheWriteHour: 0,
      output: charge.output,
      reasoning: charge.reasoning,
      reports: [index],
    });
  }

  return { responses, unusable };
}

export function modelResponses(reports: readonly Usage[]) {
  return reports[0]?.claude ? claudeResponses(reports) : codexResponses(reports);
}

function sumKnown(values: ReadonlyArray<number | null>) {
  return values.reduce<number | null>(
    (sum, value) => (value === null ? sum : (sum ?? 0) + value),
    null,
  );
}

export function sessionTokens(reports: readonly Usage[]) {
  const { responses, unusable } = modelResponses(reports);
  const cached = sumKnown(responses.map(({ cacheRead }) => cacheRead));
  const reasoning = sumKnown(responses.map((response) => response.reasoning));
  let input = 0;
  let output = 0;

  for (const response of responses) {
    input += response.input + (response.cacheRead ?? 0) + response.cacheWrite;
    output += response.output;
  }

  return {
    reported: responses.length > 0,
    usage: { input, output, cached, reasoning, unresolved: unusable.length },
  };
}
