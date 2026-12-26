import { Schema } from "effect";

import { problemOf, summariseCheckout, type CheckoutSummary } from "./checkoutSummary.ts";
import { Count } from "./count.ts";
import { repositoryKey } from "./repositoryIdentity.ts";

import type { Checkout } from "./checkout.ts";

export const RepositoryTotals = Schema.Struct({
  unavailable: Schema.optionalKey(Schema.Literal(true)),
  total: Count,
  cloned: Count,
  problems: Count,
  uncommitted: Count,
  toPush: Count,
  toPull: Count,
});
export type RepositoryTotals = typeof RepositoryTotals.Type;

export function repositoryTotals(
  repositories: ReadonlyArray<ReadonlyArray<Checkout>>,
): RepositoryTotals {
  const summaries = repositories.map((copies) => copies.map(summariseCheckout));

  const count = (matches: (copy: CheckoutSummary) => boolean) =>
    summaries.filter((copies) => copies.some(matches)).length;

  return {
    total: summaries.length,
    cloned: summaries.filter((copies) => copies.length > 0).length,
    problems: summaries.filter((copies) => problemOf(copies) !== null).length,
    uncommitted: count((copy) => copy._tag === "Read" && copy.hasChanges),
    toPush: count((copy) => copy._tag === "Read" && copy.ahead > 0),
    toPull: count((copy) => copy._tag === "Read" && (copy.behind > 0 || copy.remoteMoved)),
  };
}

export function machineRepositoryTotals(checkouts: Iterable<Checkout>) {
  const all = Array.from(checkouts);
  const listed = all.filter(({ placement }) => placement._tag === "Repositories");

  return {
    ...repositoryTotals([
      ...Map.groupBy(listed, ({ identity }) => repositoryKey(identity)).values(),
    ]),
    ...(all.some((checkout) => checkout.unavailable) && { unavailable: true as const }),
  };
}
