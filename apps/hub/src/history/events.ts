import type { Usage, Counts } from "@fleetfrog/protocol/domain/history";

const metrics = ["input", "output", "cached", "reasoning"] as const;

const zero = { input: 0, output: 0, cached: 0, reasoning: 0 };

function add(left: number, right: number) {
  return left + right;
}

function sameTokenCount(left: Counts, right: Counts) {
  return left.input === right.input && left.output === right.output;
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

export const usageVersion = "1";

export function reconcileUsage(observations: readonly Usage[]) {
  let reported = false;
  let minimum = minimumCounts(zero);
  let identified = minimum;
  let totals: Counts = zero;
  const requests = new Map<string, Counts>();
  let unresolved = 0;
  const pending = new Set<string>();

  for (const { request, last, total } of observations) {
    const previous = request ? requests.get(request) : undefined;

    const charge = last && minimumCounts(last);

    if (
      (charge && (charge.uncached < 0 || charge.nonReasoning < 0)) ||
      (previous && last && metrics.some((key) => previous[key] !== last[key]))
    ) {
      unresolved++;
      continue;
    }

    const sum = request && charge && !previous ? minimumAfter(identified, charge, add) : identified;

    if (total) {
      const floor = minimumAfter(minimum, sum, Math.max);
      const expected = charge && !request ? minimumAfter(floor, charge, Math.max) : floor;
      const next = minimumAfter(expected, minimumCounts(total), Math.max);

      if (
        metrics.some((key) => total[key] !== null && total[key] < expected[key]) ||
        next.cached + next.uncached > total.input ||
        next.reasoning + next.nonReasoning > total.output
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

    if (request && last && !previous) {
      requests.set(request, last);
    }
  }

  return { reported, usage: { ...totals, unresolved: unresolved + pending.size } };
}
