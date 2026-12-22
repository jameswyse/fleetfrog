import { Effect } from "effect";

import { countedElsewhere } from "../../usage/usageCounter.ts";
import { later } from "./eventTime.ts";

import type { SessionCost } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { PlacedResponse } from "./placeFamily.ts";
import type { Run } from "./placeRuns.ts";

interface RunTotal {
  readonly end: number | null;
  readonly known: number | null;
  readonly complete: boolean;
}

export const responsesCountedHere = Effect.fnUntraced(function* (
  owner: UserId,
  responses: readonly PlacedResponse[],
  keys?: readonly string[],
) {
  const sessions = new Set(responses.map(({ session }) => session));
  const copies = yield* countedElsewhere(owner, [...sessions], keys);
  const elsewhere = new Set(copies.map(({ session, key }) => session + key));

  return new Set(responses.filter(({ session, key }) => !elsewhere.has(session + key)));
});

export function sumCosts(left: number | null, right: number | null) {
  return left === null || right === null ? (left ?? right) : left + right;
}

export function totalsWithSubagents(runs: readonly Run[], ownTotal: (run: Run) => RunTotal) {
  const totals = new Map(runs.map((run) => [run, ownTotal(run)]));

  for (const run of runs.toReversed()) {
    const own = totals.get(run);
    const host = run.host && totals.get(run.host);

    if (run.host && own && host) {
      totals.set(run.host, {
        end: later(host.end, own.end),
        known: sumCosts(host.known, own.known),
        complete: host.complete && own.complete,
      });
    }
  }

  return totals;
}

export function costOf(total: RunTotal | undefined): SessionCost | null {
  return total === undefined || total.known === null
    ? null
    : { known: total.known, complete: total.complete };
}
