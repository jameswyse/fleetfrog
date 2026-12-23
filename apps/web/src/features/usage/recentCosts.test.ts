import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { assert, test } from "ubqtest";

import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { costRank, recentCosts } from "./recentCosts.ts";
import { usageCosting } from "./testUsage.ts";

const period = {
  ...usageCosting({
    orchard: { "2026-03-29": 4, "2026-03-31": 6 },
    kiln: { "2026-04-01": 1.5 },
  }),
  from: "2026-03-29",
  to: "2026-04-01",
  scope: { range: "month" },
  by: "project",
} as const;

function loadedCosts(result: Parameters<typeof recentCosts>[0]) {
  const costs = recentCosts(result);
  assert(costs?._tag === "Loaded");

  return costs;
}

test("each project gets its own days, with nothing on the days it wasn't used", () => {
  const costs = loadedCosts(AsyncResult.success(period));

  assert.deepEqual(costs.groups.get("orchard")?.days, [4, 0, 6, 0]);
  assert.deepEqual(costs.groups.get("kiln")?.days, [0, 0, 0, 1.5]);
  assert.equal(costs.busiestDay, 6);
});

test("usage outside every project doesn't shrink the projects' daily bars", () => {
  const { groups, series, ...rest } = period;

  const costs = loadedCosts(
    AsyncResult.success({
      ...rest,
      groups: groups.map((group) => (group.id === "orchard" ? { ...group, id: null } : group)),
      series: series.map((point) => (point.id === "orchard" ? { ...point, id: null } : point)),
    }),
  );

  assert.equal(costs.busiestDay, 1.5);
  assert.deepEqual(costs.groups.get("kiln")?.days, [0, 0, 0, 1.5]);
});

test("a failed refresh keeps the last costs and says they may be out of date", () => {
  const previous = AsyncResult.success<typeof period, ProjectsUnavailable>(period);

  const failed = AsyncResult.failWithPrevious(new ProjectsUnavailable(), {
    previous: Option.some(previous),
  });

  const costs = loadedCosts(failed);
  assert.equal(costs.groups.get("orchard")?.amount.value, 10);
  assert.deepEqual(costs.doubts, ["Couldn’t refresh costs. This may be out of date."]);
});

test("a project whose tokens have no known price ranks with those that have no cost", () => {
  const costs = recentCosts(
    AsyncResult.success({
      ...period,
      groups: period.groups.map((group) =>
        group.id === "kiln" ? { ...group, cost: null, unpriced: 100 } : group,
      ),
    }),
  );

  assert.deepEqual([costRank(costs, "orchard"), costRank(costs, "kiln")], [10, null]);
});
