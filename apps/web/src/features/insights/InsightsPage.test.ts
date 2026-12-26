import { Effect, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LoadFailed } from "../overview/LoadFailed.ts";
import { InsightsView } from "./InsightsPage.ts";
import { ReadInsights, refreshInsights } from "./readInsights.ts";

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
  incomplete: false,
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
    .keepPending("skills")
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

test("missing activity alone never promises that the hub is still reading", () => {
  const page = HtmlScene.start(InsightsView, { owner: "tester", route: AppRoute.Insights() });
  const empty = { ...report, current: { time: [], models: [], tools: [] } };
  page.loaded("insights", empty);
  assert(page.query(Locator.text("Insights will appear as sessions are read.")));
  page.loaded("insights", { ...empty, uncounted: 0, incomplete: true });
  assert.equal(page.query(Locator.text("Insights will appear as sessions are read.")), undefined);
  assert(
    page.query(
      Locator.text("Some sessions have incomplete activity. Times and results may be missing."),
    ),
  );
  assert(
    page.query(Locator.text("No turns or tool calls in this period. Try a longer date range.")),
  );
});

test(
  "session changes leave Insights alone until its five-minute refresh",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const services = yield* Layer.build(
        Layer.merge(
          Query.layer(),
          ReadInsights.toLayer(() =>
            Effect.sync(() => {
              reads++;

              return report;
            }),
          ),
        ).pipe(Layer.provideMerge(Reactivity.layer)),
      );

      yield* ReadInsights.changes({ owner: "tester", ...report.scope }).pipe(
        Stream.runDrain,
        Effect.provideContext(services),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("1 second");
      assert.equal(reads, 1);
      yield* Reactivity.invalidate(["sessions"]).pipe(Effect.provideContext(services));
      yield* TestClock.adjust("4 minutes");
      assert.equal(reads, 1);
      yield* TestClock.adjust("1 minute");
      assert.equal(reads, 2);
    }),
  ),
);

test("Skills can finish separately and a partial total never stands in for the average", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("insights", report);

  const skill = {
    skill: "prune",
    loads: 7,
    conversations: 5,
    measured: 5,
    additions: 0,
    addedCharacters: 0,
    average: null,
    characters: 240,
    first: 101,
    latest: 70,
    minimum: null,
    repeats: 2,
    compacted: 1,
    unknown: 0,
    example: null,
    sources: [{ agent: "codex", machine: null, loads: 7 }],
  } as const;

  assert(page.query(Locator.text("Read")));
  const result = { from: report.from, to: report.to, scope: report.scope, skills: [skill] };
  page.loaded("skills", result);
  assert(page.query(Locator.text("prune")));
  assert(page.query(Locator.text("5 of 7 measured")));
  assert(page.query(Locator.text("At least 240")));

  const averageUnknown = () =>
    page
      .all(HtmlLocator.role("listitem"))
      .map(Locator.textOf)
      .some((text) => /Per conversation\s*Unknown/.test(text));

  assert(averageUnknown());
  assert(page.query(Locator.text("1 after compaction")));
  assert(page.query(Locator.text("-31 from first")));
  page.loaded("skills", {
    ...result,
    skills: [{ ...skill, first: null, latest: null, minimum: 56 }],
  });
  assert(page.query(Locator.text("At least 56")));
  assert.equal(page.query(Locator.text("-31 from first")), undefined);
  page.loaded("skills", {
    ...result,
    skills: [{ ...skill, first: null, latest: null, characters: null, measured: 0 }],
  });
  assert(page.query(Locator.text("Text size unknown")));
  page.loaded("skills", {
    ...result,
    skills: [
      { ...skill, first: 115, latest: 115, additions: 2, addedCharacters: 125, measured: 1 },
    ],
  });
  assert(page.query(Locator.text("Added again by Claude Code 2 times · 125 characters")));
  assert(page.query(Locator.text("1 of 7 measured")));
  assert(averageUnknown());
  assert.equal(page.query(Locator.text("-31 from first")), undefined);
  page.loaded("skills", {
    ...result,
    skills: [
      {
        ...skill,
        loads: 0,
        measured: 0,
        conversations: 1,
        additions: 1,
        addedCharacters: 240,
        repeats: 0,
        compacted: 0,
        latest: null,
        first: null,
      },
    ],
  });
  assert(averageUnknown());
  assert(page.query(Locator.text("Added again by Claude Code 1 time · 240 characters")));
  page.loaded("insights", { ...report, current: { time: [], models: [], tools: [] } });
  assert(page.query(Locator.text("prune")));
  page.loaded("skills", { ...result, from: "2026-06-02", to: "2026-07-01" });
  page
    .keepPending("fleet")
    .keepPending("projects")
    .keepPending("day")
    .childEmit(LoadFailed, "skill-failure", { _tag: "Retried" })
    .keepPending(refreshInsights);
  assert.equal(page.query(Locator.text("prune")), undefined);
  page.loaded("skills", { ...result, scope: { ...report.scope, model: "other" } });
  assert.equal(page.query(Locator.text("prune")), undefined);
  page.loadFailed("insights", new StorageUnavailable());
  assert.equal(page.query(Locator.text("Loading skills…")), undefined);
  page.loaded("insights", report);
  page.loaded("skills", result);
  page.loadFailed("skills", new Denied());
  assert.equal(page.query(Locator.text("prune")), undefined);
  assert(page.query(Locator.text("Read")));
});
