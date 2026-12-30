import { claudeKeys, type ClaudeRecording } from "./claudeResponses.ts";
import { promptStep } from "./prices.ts";

import type { Counts, Speed, TokenCounts, Usage } from "@fleetfrog/protocol/domain/history";

export interface ModelResponse {
  readonly key: string | null;
  readonly copyKey?: string;
  readonly gapEnd?: string;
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

function messageResponses(reports: readonly Usage[], recording?: ClaudeRecording) {
  const merged = new Map<
    string,
    {
      report: Pick<ModelResponse, "at" | "model" | "speed">;
      counts: ResponseCounts;
      reports: number[];
    }
  >();

  const unusable: number[] = [];
  const keys = reports[0]?.claude ? claudeKeys(reports, recording) : undefined;

  for (const [index, usage] of reports.entries()) {
    const { at, model, speed = null, request, claude, response } = usage;
    const counts = response ?? claude;

    if (!counts || (counts.message === null && request === null)) {
      unusable.push(index);
      continue;
    }

    const key = response ? JSON.stringify(["response", counts.message]) : keys?.get(usage);

    if (!key) {
      continue;
    }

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

export function codexTurnKey({ turn, total }: Usage) {
  return turn === null || total === null ? null : JSON.stringify([turn, total.input, total.output]);
}

export function codexId({ responseId, last }: Usage) {
  return responseId && last ? JSON.stringify(["codex", responseId, last.input, last.output]) : null;
}

function sameUsage(left: Counts, right: Counts) {
  return left.input === right.input && left.output === right.output;
}

function explainsRise(charge: Counts, last: Counts, pending: readonly { last: Counts }[]) {
  return (["input", "output", "cached", "cacheWrite", "reasoning"] as const).every(
    (field) =>
      pending.reduce((sum, item) => sum + (item.last[field] ?? 0), last[field] ?? 0) ===
      (charge[field] ?? 0),
  );
}

type Breakdown = (id: string, total: Counts, charge: Counts) => boolean;

function codexResponses(reports: readonly Usage[], explained?: Breakdown) {
  const responses: ModelResponse[] = [];
  const unusable: number[] = [];
  const seen = new Set<string>();
  const models = new Map<string, string>();
  const byTurn = new Map<string, string | null>();
  const pending = new Map<string, { index: number; report: Usage; last: Counts }>();

  for (const report of reports) {
    const id = codexId(report);

    const key = codexTurnKey(report);

    if (id && key && report.last) {
      const same = JSON.stringify([key, report.last.input, report.last.output]);
      byTurn.set(same, byTurn.has(same) && byTurn.get(same) !== id ? null : id);
    }
  }

  function identity(report: Usage, key: string | null) {
    const { last } = report;

    return (
      codexId(report) ??
      (key && last ? (byTurn.get(JSON.stringify([key, last.input, last.output])) ?? null) : null)
    );
  }

  for (const report of reports) {
    const id = identity(report, codexTurnKey(report));

    if (id && report.model && !models.has(id)) {
      models.set(id, report.model);
    }
  }

  function record(
    index: number,
    { at, model, speed = null, last }: Usage,
    charge: Counts,
    key: string | null,
    id: string | null,
    gapEnd?: string,
  ) {
    if ((charge.input === 0 && charge.output === 0) || (id && seen.has(id))) {
      return;
    }

    if (id) {
      seen.add(id);
    }

    const alone = last && sameUsage(last, charge);
    const cacheWrite = charge.cacheWrite ?? 0;
    responses.push({
      key: key ?? id,
      ...(id && { copyKey: id }),
      ...(gapEnd && { gapEnd }),
      at,
      model: alone ? (model ?? models.get(id ?? "") ?? null) : null,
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

  function flush() {
    for (const [id, { index, report, last }] of pending) {
      record(index, report, last, null, id);
    }

    pending.clear();
  }

  let prior: Counts | null = null;

  for (const [index, report] of reports.entries()) {
    const { last, total } = report;
    const key = codexTurnKey(report);

    let id = identity(report, key);

    if (!total) {
      if (!id || !last) {
        unusable.push(index);
      } else if (!seen.has(id) && !pending.has(id)) {
        pending.set(id, { index, report, last });
      }

      continue;
    }

    if (id) {
      pending.delete(id);
    }

    if (key && seen.has(key)) {
      continue;
    }

    if (key) {
      seen.add(key);
    }

    const charge = chargeFor({ last, total }, prior);

    if (id && seen.has(id) && prior && (total.input < prior.input || total.output < prior.output)) {
      continue;
    }

    if (
      !id &&
      (!prior || (total.input >= prior.input && total.output >= prior.output)) &&
      last &&
      pending.size &&
      explainsRise(charge, last, [])
    ) {
      const matches = [...pending].filter(
        ([, item]) => item.report.turn === report.turn && explainsRise(last, item.last, []),
      );

      if (matches.length === 1) {
        id = matches[0]?.[0] ?? null;

        if (id) {
          pending.delete(id);
        }
      }
    }

    const start = prior;
    prior = total;

    if (last && sameUsage(last, charge)) {
      flush();
      record(index, report, charge, key, id);
      continue;
    }

    if (start && pending.size && last && id && explainsRise(charge, last, [...pending.values()])) {
      let { input, output } = start;

      for (const [name, item] of pending) {
        input += item.last.input;
        output += item.last.output;
        const turn = item.report.turn;

        if (turn) {
          const intermediate = JSON.stringify([turn, input, output]);
          const same = JSON.stringify([intermediate, item.last.input, item.last.output]);

          if (!byTurn.has(same)) {
            byTurn.set(same, name);
          }
        }
      }

      flush();
      record(index, report, last, key, id);
      continue;
    }

    if (charge.input || charge.output) {
      for (const item of pending.values()) {
        unusable.push(item.index);
      }

      pending.clear();

      if (id && last && explained?.(id, total, charge)) {
        record(index, report, last, key, id);
      } else {
        const range = id
          ? JSON.stringify([
              "rise",
              id,
              total.input,
              total.output,
              charge.input,
              charge.output,
              charge.cached,
              charge.cacheWrite ?? 0,
              charge.reasoning,
            ])
          : null;

        record(index, report, charge, key, range, id ?? undefined);
      }
    }
  }

  flush();

  return { responses, unusable };
}

export function peerBreakdown(copies: readonly Usage[][]): Breakdown {
  const ends = new Map<string, { responses: ModelResponse[]; index: number }[]>();
  const endpoint = (id: string, total: Counts) => JSON.stringify([id, total.input, total.output]);

  for (const reports of copies) {
    const { responses } = codexResponses(reports);

    for (const [index, { reports: indexes, copyKey }] of responses.entries()) {
      const total = reports[indexes[0] ?? -1]?.total;

      if (!total || !copyKey) {
        continue;
      }

      const key = endpoint(copyKey, total);
      const matches = ends.get(key) ?? [];
      matches.push({ responses, index });
      ends.set(key, matches);
    }
  }

  return (id, total, charge) =>
    ends.get(endpoint(id, total))?.some(({ responses, index }) => {
      let input = charge.input;
      let output = charge.output;
      let cached = charge.cached ?? 0;
      let written = charge.cacheWrite ?? 0;
      let reasoning = charge.reasoning ?? 0;

      for (let i = index; i >= 0; i--) {
        const part = responses[i];

        if (!part?.key || part.gapEnd) {
          break;
        }

        input -= part.input + (part.cacheRead ?? 0) + part.cacheWrite;
        output -= part.output;
        cached -= part.cacheRead ?? 0;
        written -= part.cacheWrite;
        reasoning -= part.reasoning ?? 0;

        if (input < 0 || output < 0) {
          break;
        }

        if (input === 0 && output === 0) {
          return cached === 0 && written === 0 && reasoning === 0;
        }
      }

      return false;
    }) ?? false;
}

export function modelResponses(
  reports: readonly Usage[],
  explained?: Breakdown,
  recording?: ClaudeRecording,
) {
  return reports[0]?.claude || reports[0]?.response
    ? messageResponses(reports, recording)
    : codexResponses(reports, explained);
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
