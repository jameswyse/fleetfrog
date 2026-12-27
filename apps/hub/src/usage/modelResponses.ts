import { promptStep } from "./prices.ts";

import type { Counts, Speed, TokenCounts, Usage } from "@fleetfrog/protocol/domain/history";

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

type ResponseCounts = NonNullable<Usage["response"]>;

function highest(left: number | null, right: number | null) {
  return left === null || right === null ? (left ?? right) : Math.max(left, right);
}

function messageResponses(reports: readonly Usage[]) {
  const merged = new Map<
    string,
    {
      report: Pick<ModelResponse, "at" | "model" | "speed">;
      counts: ResponseCounts;
      reports: number[];
    }
  >();

  const unusable: number[] = [];

  for (const [index, { at, model, speed = null, request, claude, response }] of reports.entries()) {
    const counts = response ?? claude;

    if (!counts || (counts.message === null && request === null)) {
      unusable.push(index);
      continue;
    }

    const key = JSON.stringify(
      response ? ["response", counts.message] : [counts.message, request, counts.advisor ?? null],
    );

    const prior = merged.get(key);
    const merges = prior?.reports ?? [];
    merges.push(index);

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
            ...counts,
            uncached: highest(counts.uncached, prior.counts.uncached),
            cached: highest(counts.cached, prior.counts.cached),
            cacheWrite: highest(counts.cacheWrite, prior.counts.cacheWrite),
            cacheWriteHour: highest(
              counts.cacheWriteHour ?? null,
              prior.counts.cacheWriteHour ?? null,
            ),
            output: highest(counts.output, prior.counts.output),
            reasoning: highest(counts.reasoning, prior.counts.reasoning),
          }
        : counts,
      reports: merges,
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
  return reports[0]?.claude || reports[0]?.response
    ? messageResponses(reports)
    : codexResponses(reports);
}

type Tokens = Omit<TokenCounts, "cacheRead"> & { readonly cacheRead: number | null };

export function addTokens(total: TokenCounts | null, more: Tokens | null): TokenCounts | null {
  return more === null
    ? total
    : {
        input: more.input + (total?.input ?? 0),
        cacheRead: (more.cacheRead ?? 0) + (total?.cacheRead ?? 0),
        cacheWrite: more.cacheWrite + (total?.cacheWrite ?? 0),
        output: more.output + (total?.output ?? 0),
        reasoning:
          more.reasoning === null
            ? (total?.reasoning ?? null)
            : more.reasoning + (total?.reasoning ?? 0),
      };
}

export function sessionTokens(reports: readonly Usage[]) {
  const { responses, unusable } = modelResponses(reports);
  const tokens = responses.reduce(addTokens, null);

  return tokens === null
    ? ({ reported: false, unresolved: unusable.length } as const)
    : ({ ...tokens, reported: true, unresolved: unusable.length } as const);
}
