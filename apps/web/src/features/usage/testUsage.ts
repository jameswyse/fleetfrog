import type { UsageReport, UsageTotal } from "@fleetfrog/protocol/domain/usage";

const free: UsageTotal = {
  sessions: 1,
  input: 100,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: null,
  cost: 0,
  cacheSaving: 0,
  cacheHitRate: 0,
  unpriced: 0,
};

export function usageCosting(
  costs: Readonly<Record<string, Readonly<Record<string, number>>>>,
): UsageReport {
  const groups = Object.entries(costs).map(([id, days]) => ({
    ...free,
    id,
    cost: Object.values(days).reduce((sum, cost) => sum + cost, 0),
  }));

  return {
    total: {
      ...free,
      sessions: groups.length,
      input: groups.length * free.input,
      cost: groups.reduce((sum, { cost }) => sum + cost, 0),
    },
    agents: [],
    groups,
    series: Object.entries(costs).flatMap(([id, days]) =>
      Object.entries(days).map(([start, cost]) => ({
        start,
        id,
        tokens: free.input,
        cost,
        unpriced: 0,
      })),
    ),
    topSessions: { cost: [], tokens: [] },
    uncounted: 0,
    claudeUsageMayBeIncompleteBefore: null,
  };
}
