import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";

import { LoadFailed } from "../overview/LoadFailed.ts";
import { InsightsView } from "./InsightsPage.ts";
import { refreshInsights } from "./readInsights.ts";

const common = {
  agent: "codex",
  tool: "Read",
  count: 10,
  known: 10,
  failed: 1,
  timed: 10,
  noMatch: 0,
  duration: 10000,
  median: 1000,
  longest: null,
  failure: null,
} as const;

const report = {
  from: "2026-06-01",
  to: "2026-06-30",
  scope: { range: "month" },
  uncounted: 1,
  repositories: [],
  machines: [],
  modelChoices: ["orchard"],
  current: {
    time: [],
    models: [],
    tools: [{ ...common, tool: "Rare", count: 2, timed: 2, failed: 2, known: 2 }, common],
  },
  previous: { time: [], models: [], tools: [{ ...common, failed: 0 }] },
} as const;

test("a new filter keeps results in place while loading, but a refusal clears them", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { model: "orchard" } }),
  });

  page.loaded("insights", report, { waiting: true });
  assert(page.query(Locator.text("Read")));
  assert(page.query(Locator.attr("aria-busy", "true")));
  page.loadFailed("insights", new Denied());
  assert.equal(page.query(Locator.text("Read")), undefined);
  page
    .keepPending("fleet")
    .keepPending("day")
    .keepPending("projects")
    .childEmit(LoadFailed, "failure", { _tag: "Retried" })
    .keepPending(refreshInsights);
});

test("two failures from two calls do not outrank a tool with ten results", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { sort: "failed" } }),
  }).loaded("insights", report);

  const names = page.all(HtmlLocator.role("heading")).map(Locator.textOf);
  assert(
    names.includes("Rare") &&
      names.includes("Read") &&
      names.indexOf("Read") < names.indexOf("Rare"),
  );
  assert(page.query(Locator.text("2 of 2")));
  assert(page.query(Locator.text("+10 pp")));
});

test("when failures drop to zero the change leads to the previous period's failure", () => {
  const session = SessionId.make("06b2944f-dbfb-452a-9bc8-81c886069684");

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("insights", {
    ...report,
    current: { ...report.current, tools: [{ ...common, failed: 0 }] },
    previous: {
      ...report.previous,
      tools: [{ ...common, failed: 5, failure: { session, from: 4, numbering: 1 } }],
    },
  });

  const link = page.get(HtmlLocator.role("link", { name: /previous period/ }));
  assert.equal(
    link.attrs?.href,
    AppRoute.Session.href({
      params: { session },
      search: { at: 4, numbering: 1, from: "insights" },
    }),
  );
});
