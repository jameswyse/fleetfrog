import { Option } from "effect";
import { assert, test } from "ubqtest";

import { isLeavingOptionsOut, withRememberedOptions } from "./rememberedRoute.ts";
import { AppRoute } from "./routes.ts";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const machine = "/fleet/aaaaaaaa-0000-4000-8000-000000000000";
const project = "/projects/bbbbbbbb-0000-4000-8000-000000000000";

const chosen = {
  repositoryView: "grid",
  usage: {
    range: "week",
    by: "model",
    measure: "tokens",
    sort: { by: "output", descending: false },
    columns: ["output"],
  },
  machine: { metric: "memory", range: "day" },
} satisfies Pick<Preferences, "usage" | "machine" | "repositoryView">;

const nothingChosen = { usage: {}, machine: {}, repositoryView: "local-work" } as const;

const parse = (address: string) => Option.getOrThrow(AppRoute.parse(address));

function opened(
  address: string,
  preferences: Pick<Preferences, "usage" | "machine" | "repositoryView">,
) {
  const route = parse(address);

  return isLeavingOptionsOut(route) ? withRememberedOptions(route, preferences) : null;
}

for (const [address, search] of [
  ["/usage", { range: "week", by: "model", measure: "tokens", sort: "output", order: "ascending" }],
  [machine, { range: "day", metric: "memory", measure: "tokens" }],
  [`${project}?tab=usage`, { tab: "usage", measure: "tokens" }],
] as const) {
  test(`${address} opens with the chosen options, and its new address opens the same view`, () => {
    const route = opened(address, chosen);
    assert(route);
    assert.deepEqual<unknown>(route.search, search);
    assert.deepEqual<unknown>(parse(AppRoute.print(route)), route);
  });
}

for (const [address, search] of [
  ["/usage", { range: "month" }],
  [machine, { range: "hour" }],
  [`${project}?tab=usage`, { tab: "usage", measure: "cost" }],
] as const) {
  test(`${address} names the usual options for someone who has chosen none`, () => {
    assert.deepEqual<unknown>(opened(address, nothingChosen)?.search, search);
  });
}

for (const address of [
  "/usage?by=day",
  "/usage?project=none",
  "/usage?from=2026-01-01&to=2026-01-31",
  `${machine}?metric=cpu`,
  `${machine}?tab=disk`,
  `${project}?tab=usage&measure=cost`,
  project,
  "/fleet",
]) {
  test(`${address} opens as it is`, () => {
    assert.equal(opened(address, chosen), null);
  });
}

test("the first visit opens local work, and only a bare Repos link uses the saved view", () => {
  assert.deepEqual(opened("/repos", nothingChosen), AppRoute.LocalWork());
  assert.deepEqual(opened("/repos", chosen), AppRoute.RepositoryGrid());
  assert.deepEqual(
    opened("/repos", { ...chosen, repositoryView: "pull-requests" }),
    AppRoute.PullRequests(),
  );

  for (const search of ["?filter=changes", "?q=api", "?repo=shop"]) {
    assert.deepEqual<AppRoute | null>(
      opened(`/repos${search}`, nothingChosen),
      parse(`/repos/grid${search}`),
    );
  }

  for (const address of [
    "/repos/archive",
    "/repos/grid",
    "/repos/local-work",
    "/repos/pull-requests",
  ]) {
    assert.equal(opened(address, nothingChosen), null);
  }
});
