import type { Usage, Counts } from "@fleetfrog/protocol/domain/history";

const metrics = ["input", "output", "cached", "reasoning"] as const;

const zero = { input: 0, output: 0, cached: 0, reasoning: 0 };

function add(left: number, right: number) {
  return left + right;
}

function minimumAfter(
  prior: typeof zero,
  charge: Counts,
  combine: (left: number, right: number) => number,
) {
  return {
    input: combine(prior.input, charge.input),
    output: combine(prior.output, charge.output),
    cached: combine(prior.cached, charge.cached ?? 0),
    reasoning: combine(prior.reasoning, charge.reasoning ?? 0),
  };
}

export function usageTotals(observations: readonly Usage[]) {
  let minimum = zero;
  let totals: Counts = minimum;
  const requests = new Map<string, Counts>();
  let unresolved = 0;
  let cumulative = false;

  for (const { request, last, total } of observations) {
    const previous = request ? requests.get(request) : undefined;

    if (previous && last && metrics.some((key) => previous[key] !== last[key])) {
      unresolved++;
      continue;
    }

    const expected = last
      ? minimumAfter(minimum, last, cumulative || previous ? Math.max : add)
      : minimum;

    if (total) {
      if (metrics.some((key) => total[key] !== null && total[key] < expected[key])) {
        unresolved++;
        continue;
      }

      cumulative = true;
      minimum = {
        ...total,
        cached: total.cached ?? expected.cached,
        reasoning: total.reasoning ?? expected.reasoning,
      };
      totals = total;
    } else if (!last || !request) {
      unresolved++;
    } else if (!previous) {
      if (cumulative || metrics.some((key) => !Number.isSafeInteger(expected[key]))) {
        unresolved++;
      } else {
        minimum = expected;
        totals = {
          ...expected,
          cached: totals.cached === null || last.cached === null ? null : expected.cached,
          reasoning:
            totals.reasoning === null || last.reasoning === null ? null : expected.reasoning,
        };
      }
    }

    if (request && last && !previous) {
      requests.set(request, last);
    }
  }

  return { ...totals, unresolved };
}
