import { claudeResponses } from "./claudeResponses.ts";

import type { Usage, Counts } from "@fleetfrog/protocol/domain/history";

const metrics = ["input", "output", "cached", "reasoning"] as const;

const zero = { input: 0, output: 0, cached: 0, reasoning: 0 };

function add(left: number, right: number) {
  return left + right;
}

function sameTokenCount(left: Counts, right: Counts) {
  return left.input === right.input && left.output === right.output;
}

function tokenPair({ input, output }: Counts) {
  return `${input}/${output}`;
}

function countsDiffer(left: Counts, right: Counts) {
  return metrics.some((key) => left[key] !== right[key]);
}

function minimumCounts({ input, output, cached, reasoning }: Counts) {
  return {
    input,
    output,
    cached: cached ?? 0,
    uncached: cached === null ? 0 : input - cached,
    reasoning: reasoning ?? 0,
    nonReasoning: reasoning === null ? 0 : output - reasoning,
  };
}

type Minimum = ReturnType<typeof minimumCounts>;

function minimumAfter(
  prior: Minimum,
  charge: Minimum,
  combine: (left: number, right: number) => number,
) {
  return {
    input: combine(prior.input, charge.input),
    output: combine(prior.output, charge.output),
    cached: combine(prior.cached, charge.cached),
    uncached: combine(prior.uncached, charge.uncached),
    reasoning: combine(prior.reasoning, charge.reasoning),
    nonReasoning: combine(prior.nonReasoning, charge.nonReasoning),
  };
}

function fitsBreakdown(minimum: Minimum, total: Counts) {
  return (
    minimum.cached + minimum.uncached <= total.input &&
    minimum.reasoning + minimum.nonReasoning <= total.output
  );
}

function sameBreakdown(left: Minimum, right: Minimum) {
  return (
    left.cached === right.cached &&
    left.uncached === right.uncached &&
    left.reasoning === right.reasoning &&
    left.nonReasoning === right.nonReasoning
  );
}

type ModelTokens = Pick<Usage, "model"> & Pick<Counts, "input" | "output">;
type ResponseUsage = { last: Counts; model: Usage["model"] };

function groupByModel(credits: readonly ResponseUsage[], totals: Counts) {
  const models = new Map<string, ModelTokens>();

  let { input, output } = totals;

  for (const { model, last } of credits) {
    if (model === null) {
      continue;
    }

    input -= last.input;
    output -= last.output;
    const prior = models.get(model);
    models.set(model, {
      model,
      input: (prior?.input ?? 0) + last.input,
      output: (prior?.output ?? 0) + last.output,
    });
  }

  const byModel = Array.from(models.values());

  if (input || output) {
    byModel.push({ model: null, input, output });
  }

  return byModel;
}

export const usageVersion = "3";

export function reconcileUsage(records: readonly Usage[]) {
  const { observations, unresolved: ambiguous } = records[0]?.claude
    ? claudeResponses(records)
    : { observations: records, unresolved: 0 };

  let reported = false;
  let minimum = minimumCounts(zero);
  let identified = minimum;
  let totals: Counts = zero;
  const requests = new Map<string, ResponseUsage | null>();
  let unresolved = ambiguous;
  const pending = new Set<string>();
  const anonymous = new Set<string>();

  let evidence = minimum;
  const credits: ResponseUsage[] = [];
  let confirmed = 0;

  for (const { model, request, last, total } of observations) {
    const previous = request ? requests.get(request) : undefined;

    if (request && previous === undefined) {
      requests.set(request, null);
    }

    const charge = last && minimumCounts(last);
    const conflict = previous && last && countsDiffer(previous.last, last);

    if (conflict || (charge && (charge.uncached < 0 || charge.nonReasoning < 0))) {
      unresolved++;
      continue;
    }

    const sum = request && charge && !previous ? minimumAfter(identified, charge, add) : identified;

    const overlap = pending.size > 0;

    if (total) {
      const floor = minimumAfter(minimum, sum, Math.max);
      const expected = charge && !request ? minimumAfter(floor, charge, Math.max) : floor;
      const next = minimumAfter(expected, minimumCounts(total), Math.max);

      if (
        metrics.some((key) => total[key] !== null && total[key] < expected[key]) ||
        !fitsBreakdown(next, total)
      ) {
        unresolved++;
        continue;
      }

      if (!sameTokenCount(total, minimum)) {
        pending.clear();
      } else if (request && last) {
        pending.delete(request);
      }

      minimum = next;
      totals = total;
    } else if (!last || !request) {
      if (last) {
        anonymous.add(tokenPair(last));
      }

      unresolved++;
    } else if (!previous) {
      if (metrics.some((key) => !Number.isSafeInteger(sum[key]))) {
        unresolved++;
        continue;
      }

      if (pending.size || !sameTokenCount(minimum, identified)) {
        pending.add(request);
      } else {
        minimum = sum;
        totals = {
          input: sum.input,
          output: sum.output,
          cached: totals.cached === null || last.cached === null ? null : sum.cached,
          reasoning: totals.reasoning === null || last.reasoning === null ? null : sum.reasoning,
        };
      }
    }

    if (total || (request && last)) {
      reported = true;
    }

    identified = total && sameTokenCount(sum, total) ? minimum : sum;

    const response = last && !previous ? { last, model } : null;

    if (request && response) {
      requests.set(request, response);
    }

    const advanced = !sameTokenCount(evidence, minimum);

    const fresh = response && previous === undefined && !anonymous.has(tokenPair(response.last));
    const expected = advanced && !overlap && fresh && charge && minimumAfter(evidence, charge, add);

    const exact = expected && sameTokenCount(expected, minimum);
    const combined = minimumAfter(exact ? expected : evidence, minimum, Math.max);

    if (!fitsBreakdown(combined, minimum)) {
      credits.length = confirmed;
      evidence = minimum;
      continue;
    }

    if (exact) {
      credits.push(response);
    }

    evidence = combined;

    if (sameBreakdown(combined, minimum)) {
      confirmed = credits.length;
    }
  }

  for (const { request, model, last } of observations) {
    const claimed = request && requests.get(request);

    if (
      claimed &&
      ((model !== null && model !== claimed.model) || (last && countsDiffer(last, claimed.last)))
    ) {
      claimed.model = null;
    }
  }

  return {
    reported,
    usage: { ...totals, unresolved: unresolved + pending.size },
    byModel: groupByModel(credits, totals),
  };
}
