import { Effect } from "effect";

import { countedElsewhere, responseKeys } from "../../usage/usageCounter.ts";
import { later } from "./eventTime.ts";

import type { SessionCost } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { PlacedResponse } from "./placeFamily.ts";
import type { Run } from "./placeRuns.ts";

export interface PartialCost {
  readonly known: number | null;
  readonly complete: boolean;
}

export interface RunTotal extends PartialCost {
  readonly end: number | null;
}

export const responsesCountedHere = Effect.fnUntraced(function* (
  owner: UserId,
  responses: readonly PlacedResponse[],
  keys?: readonly string[],
) {
  const sessions = new Set(responses.map(({ session }) => session));
  const copies = yield* countedElsewhere(owner, [...sessions], keys);
  const elsewhere = new Set(copies.map(({ session, key }) => session + key));

  return new Set(
    responses.filter(
      (response) => !responseKeys(response).some((key) => elsewhere.has(response.session + key)),
    ),
  );
});

export function addCosts(costs: readonly PartialCost[]) {
  return costs.reduce(
    (sum, { known, complete }): PartialCost => ({
      known: sum.known === null || known === null ? (sum.known ?? known) : sum.known + known,
      complete: sum.complete && complete,
    }),
    { known: null, complete: true },
  );
}

export function addRuns(host: RunTotal, run: RunTotal): RunTotal {
  return { ...addCosts([host, run]), end: later(host.end, run.end) };
}

export function totalsWithSubagents<Total>(
  runs: readonly Run[],
  ownTotal: (run: Run) => Total,
  add: (host: Total, run: Total) => Total,
) {
  const totals = new Map(runs.map((run) => [run, ownTotal(run)]));

  for (const run of runs.toReversed()) {
    const own = totals.get(run);
    const host = run.host && totals.get(run.host);

    if (run.host && own && host) {
      totals.set(run.host, add(host, own));
    }
  }

  return totals;
}

export function costOf(cost: PartialCost | undefined): SessionCost | null {
  return cost === undefined || cost.known === null
    ? null
    : { known: cost.known, complete: cost.complete };
}
