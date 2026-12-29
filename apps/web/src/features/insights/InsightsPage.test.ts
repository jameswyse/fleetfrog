import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Query, type View } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LoadFailed } from "../overview/LoadFailed.ts";
import { backFrom } from "../sessions/sessionOrigin.ts";
import { InsightsView } from "./InsightsPage.ts";
import { InsightTip, InsightTipProps } from "./InsightTip.ts";
import { ReadInsights, refreshInsights } from "./readInsights.ts";

const decodeTip = Schema.decodeUnknownSync(InsightTipProps);

function tip<M, R>(view: View.Node<M, R>, text: string) {
  return Scene.children(view, InsightTip)
    .map(({ props }) => decodeTip(props))
    .find((item) => item.text === text);
}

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

test("a live refresh keeps matching results in place, but a refusal clears them", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "tools", model: "orchard" } }),
  });

  page.loaded(
    "insights",
    { ...report, scope: { ...report.scope, model: "orchard" } },
    { waiting: true },
  );
  assert(page.query(Locator.text("Read")));
  assert(page.query(Locator.text("Refreshing insights")));
  page.loadFailed("insights", new Denied());
  assert.equal(page.query(Locator.text("Read")), undefined);
  page
    .keepPending("fleet")
    .keepPending("day")
    .keepPending("projects")
    .expectMount(keepTabInView({ current: "Tools" }))
    .childEmit(LoadFailed, "failure", { _tag: "Retried" })
    .keepPending(refreshInsights);
});

test("two failures from two calls do not outrank a tool with ten results", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "tools", sort: "failed" } }),
  }).loaded("insights", report);

  const names = page.all(HtmlLocator.role("heading")).map(Locator.textOf);
  assert(
    names.includes("Rare") &&
      names.includes("Read") &&
      names.indexOf("Read") < names.indexOf("Rare"),
  );
  assert(page.query(Locator.text("2 of 2")));
  assert.equal(tip(page.view, "↑ 10 pp")?.hint, "0.0% in the previous 30 days");
});

test("when failures drop to zero the change leads to the previous period's failure", () => {
  const session = SessionId.make("06b2944f-dbfb-452a-9bc8-81c886069684");

  const tools = AppRoute.Insights({
    search: {
      tab: "tools",
      agent: "codex",
      sort: "failed",
      from: report.from,
      to: report.to,
      repository: null,
    },
  });

  const page = HtmlScene.start(InsightsView, { owner: "tester", route: tools }).loaded("insights", {
    ...report,
    current: { ...report.current, tools: [{ ...common, failed: 0 }] },
    previous: {
      ...report.previous,
      tools: [{ ...common, failed: 5, failure: { session, from: 4, numbering: 1 } }],
    },
  });

  const link = tip(page.view, "↓ 50 pp")?.link;
  assert(link?.action.includes("previous period"));
  assert(link);
  const route = Option.getOrThrow(AppRoute.parse(link.href));
  assert(route._tag === "Session");
  assert.equal(route.params.session, session);
  assert.match(route.search, { at: 4, numbering: 1, from: "insights" });
  assert.deepEqual(
    backFrom({ route, overview: AppRoute.Sessions(), library: AppRoute.Library() }).route,
    tools,
  );
});

test("missing activity alone never promises that the hub is still reading", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "tools" } }),
  });

  const empty = { ...report, current: { time: [], models: [], tools: [] } };
  page.loaded("insights", empty);
  assert(page.query(Locator.text("Insights will appear as sessions are read.")));
  page.loaded("insights", { ...empty, uncounted: 0, incomplete: true });
  assert.equal(page.query(Locator.text("Insights will appear as sessions are read.")), undefined);
  assert(page.query(Locator.text("No tool calls in this period. Try a longer date range.")));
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

      yield* ReadInsights.changes({ section: "tools", owner: "tester", ...report.scope }).pipe(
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

const addedCopy = {
  skill: "prune",
  loads: 0,
  conversations: 1,
  measured: 0,
  additions: 1,
  addedCharacters: 240,
  average: null,
  characters: 240,
  first: null,
  latest: null,
  minimum: null,
  repeats: 0,
  compacted: 0,
  unknown: 0,
  example: null,
  sources: [{ agent: "claude-code", machine: null, loads: 0 }],
} as const;

test("empty Skills waits for the session count and offers a retry if it fails", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "skills" } }),
  }).loaded("skills", { from: report.from, to: report.to, scope: report.scope, skills: [] });

  const empty = Locator.text("No skill loads in this period. Try a longer date range.");
  assert.equal(page.query(empty), undefined);
  assert(page.query(Locator.attr("data-loading", "pane")));

  page.loadFailed("insights", new StorageUnavailable());
  assert.equal(page.query(empty), undefined);
  page
    .keepPending("fleet")
    .keepPending("projects")
    .keepPending("day")
    .keepPending("stored")
    .expectMount(keepTabInView({ current: "Skills" }))
    .childEmit(LoadFailed, "failure", { _tag: "Retried" })
    .keepPending(refreshInsights);

  page.loaded("insights", report);
  assert(page.query(Locator.text("Insights will appear as sessions are read.")));
  page.loaded("insights", { ...report, uncounted: 0 });
  assert(page.query(empty));
});

test("Skills only shows matching results and a partial total never stands in for the average", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "skills" } }),
  });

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

  assert.equal(page.query(Locator.text("Read")), undefined);
  const result = { from: report.from, to: report.to, scope: report.scope, skills: [skill] };
  page.loaded("stored", result);
  assert(page.query(Locator.text("prune")));
  page.loaded("insights", report);
  page.loaded("skills", result);
  assert(page.query(Locator.text("prune")));
  assert(page.query(Locator.text("5 of 7 measured")));
  assert(page.query(Locator.text("At least 240")));

  const averageUnknown = () =>
    page
      .all(HtmlLocator.role("listitem"))
      .map(Locator.textOf)
      .some((text) => /Chars per conversation\s*Unknown/.test(text));

  assert(averageUnknown());
  assert(page.all(Locator.text("1 after compaction")).length > 0);
  assert.equal(tip(page.view, "↓ 31 from first")?.hint, "101 characters on first load");
  page.loaded("skills", {
    ...result,
    skills: [{ ...skill, first: null, latest: null, minimum: 56 }],
  });
  assert(page.query(Locator.text("At least 56")));
  assert.equal(tip(page.view, "↓ 31 from first"), undefined);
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
  assert(page.query(Locator.text("Added again by Claude 2 times · 125 characters")));
  assert(page.query(Locator.text("1 of 7 measured")));
  assert(averageUnknown());
  assert.equal(tip(page.view, "↓ 31 from first"), undefined);
  page.loaded("skills", { ...result, skills: [addedCopy] });
  assert(averageUnknown());
  assert(page.query(Locator.text("Added again by Claude 1 time · 240 characters")));
  page.loaded("insights", { ...report, current: { time: [], models: [], tools: [] } });
  assert(page.query(Locator.text("prune")));
  page.loaded("skills", { ...result, from: "2026-06-02", to: "2026-07-01" });
  page
    .keepPending("fleet")
    .keepPending("projects")
    .keepPending("day")
    .expectMount(keepTabInView({ current: "Skills" }))
    .childEmit(LoadFailed, "skill-failure", { _tag: "Retried" })
    .keepPending(refreshInsights);
  assert.equal(page.query(Locator.text("prune")), undefined);
  page.loaded("skills", { ...result, scope: { ...report.scope, model: "other" } });
  assert.equal(page.query(Locator.text("prune")), undefined);
  page.loadFailed("insights", new StorageUnavailable());
  assert.equal(page.query(Locator.attr("data-loading", "pane")), undefined);
  page.loaded("insights", report);
  page.loaded("skills", result);
  page.loadFailed("skills", new Denied());
  assert.equal(page.query(Locator.text("prune")), undefined);
  assert.equal(page.query(Locator.text("Read")), undefined);
});

const values = { sessions: 19, cost: 48, unpriced: 0, worked: 7200000, tokens: 21000 };

const overview = {
  from: report.from,
  to: report.to,
  scope: report.scope,
  days: [],
  modelChoices: [],
  current: values,
  previous: { ...values, sessions: 10 },
  uncounted: 0,
  incomplete: false,
};

test("the overview explains measured text when Claude adds a copy without a new load", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("overview", overview);

  const selection = { from: report.from, to: report.to, scope: report.scope };

  page.loaded("skills", { ...selection, skills: [addedCopy] });
  assert(page.query(Locator.text("Most measured text")));
  assert(page.query(Locator.text("240 characters · 1 added copy")));
  page.loaded("skills", {
    ...selection,
    skills: [{ ...addedCopy, loads: 2, measured: 1, characters: 360, additions: 2 }],
  });
  assert(page.query(Locator.text("360 characters · 1 of 2 loads · 2 added copies")));
});

test("totals and report links work before tools arrive and a refusal removes the numbers", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("overview", overview);

  assert(tip(page.view, "19"));
  assert(tip(page.view, "0%"));
  assert.equal(tip(page.view, "↑ 90%")?.hint, "10 in the previous 30 days");
  assert(page.query(HtmlLocator.role("link", { name: "Usage" })));
  assert.equal(
    page.get(HtmlLocator.role("link", { name: "Sessions" })).attrs?.href,
    AppRoute.Sessions.href({ search: { from: report.from, to: report.to } }),
  );
  assert(page.query(HtmlLocator.role("link", { name: "Tools" })));
  page.loaded("tools", report);
  assert(tip(page.view, "12"));
  assert(page.query(Locator.text("Highest failure rate")));
  assert.equal(page.all(Locator.text("Read")).length, 2);
  page.loadFailed("overview", new Denied());
  assert.equal(tip(page.view, "19"), undefined);
  assert.equal(page.query(Locator.text("Read")), undefined);
});

test("links carry custom dates and provider, and unpriced comparisons stay hidden", () => {
  const project = "bb74a8ee-5486-4831-9d9b-00a30a466cf0";
  const machine = MachineId.make("11af0772-36fa-438a-a60d-c56b73cec73f");
  const search = { from: report.from, to: report.to, agent: "codex", project, machine } as const;

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search }),
  }).loaded("overview", {
    ...overview,
    scope: { ...report.scope, ...search },
    current: { ...values, cost: null, unpriced: 21000 },
  });

  assert(page.query(Locator.text("Unpriced")));
  assert.equal(
    page.get(HtmlLocator.role("link", { name: "19 sessions" })).attrs?.href,
    page.get(HtmlLocator.role("link", { name: "Sessions" })).attrs?.href,
  );
  assert.equal(
    page.get(HtmlLocator.role("link", { name: "Sessions" })).attrs?.href,
    AppRoute.Sessions.href({
      search: {
        from: report.from,
        to: report.to,
        projects: [project],
        machines: [machine],
        agents: ["codex"],
      },
    }),
  );
  assert.equal(
    page.get(HtmlLocator.role("link", { name: "Skills" })).attrs?.href,
    AppRoute.Insights.href({ search: { ...search, tab: "skills" } }),
  );
  assert.equal(
    page.get(HtmlLocator.role("link", { name: "Usage" })).attrs?.href,
    AppRoute.Usage.href({ search: { ...search, measure: "cost" } }),
  );
});

test("cards from different periods cannot supply totals and offer a retry", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("overview", overview);

  page.loaded("tools", { ...report, from: "2026-06-02", to: "2026-07-01" });
  assert.equal(tip(page.view, "12"), undefined);
  assert(page.query(Locator.text("Preview unavailable")));
  assert(page.query(HtmlLocator.role("button", { name: "Retry previews" })));
  page.loaded("tools", report);
  assert(tip(page.view, "12"));
  assert.equal(page.query(Locator.text("Preview unavailable")), undefined);
});

test("a rare tool failure stays nonzero on the preview", () => {
  const search = { model: "orchard" };
  const scope = { ...report.scope, ...search };

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search }),
  })
    .loaded("overview", { ...overview, scope })
    .loaded("tools", {
      ...report,
      scope,
      current: { ...report.current, tools: [{ ...common, count: 3000, known: 3000 }] },
    });

  assert(page.query(Locator.text("<0.1% · 1 of 3,000 · Codex")));
});

test("the Model filter ignores a previous provider while tool choices catch up", () => {
  const scope = { ...report.scope, agent: "codex" } as const;

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { agent: "codex" } }),
  })
    .loaded("overview", { ...overview, scope, modelChoices: ["orchard", "usage-only"] })
    .loaded("insights", { ...report, scope })
    .loaded(
      "tools",
      { ...report, scope: { ...report.scope, agent: "claude-code" }, modelChoices: ["stale"] },
      { waiting: true },
    );

  const bar = () =>
    Scene.children(page.view).find((child) => child.key === "insights-filters")?.props;

  assert.match(bar(), {
    fields: [
      { id: "provider" },
      { id: "model", loading: true, options: [{ label: "orchard" }, { label: "usage-only" }] },
      { id: "project" },
      { id: "repository" },
      { id: "machine" },
    ],
  });

  const failure = (options: readonly { label: string }[]) => {
    page.loadFailed("tools", new StorageUnavailable());
    assert.match(bar(), {
      fields: [
        { id: "provider" },
        { id: "model", problem: "Some models could not be loaded.", options },
        { id: "project" },
        { id: "repository" },
        { id: "machine" },
      ],
    });
  };

  failure([{ label: "orchard" }, { label: "usage-only" }]);
  page.loaded("tools", { ...report, scope, modelChoices: ["selected"] });
  assert.match(bar(), {
    fields: [
      { id: "provider" },
      {
        id: "model",
        loading: false,
        options: [{ label: "orchard" }, { label: "selected" }, { label: "usage-only" }],
      },
      { id: "project" },
      { id: "repository" },
      { id: "machine" },
    ],
  });
  failure([{ label: "orchard" }, { label: "selected" }, { label: "usage-only" }]);
});

test("only offer Sessions when it can apply the entire selection", () => {
  for (const search of [{ model: "orchard" }, { repository: null }]) {
    const page = HtmlScene.start(InsightsView, {
      owner: "tester",
      route: AppRoute.Insights({ search }),
    }).loaded("overview", { ...overview, scope: { ...overview.scope, ...search } });

    assert.equal(page.query(HtmlLocator.role("link", { name: "Sessions" })), undefined);
    assert.equal(page.query(HtmlLocator.role("link", { name: "19 sessions" })), undefined);
    assert(page.query(Locator.text("19 sessions")));
  }
});

test("empty results preserve the report links and have no API cost estimate", () => {
  const current = { sessions: 0, tokens: 0, worked: 0, cost: null, unpriced: 0 };
  const empty = { ...report, uncounted: 0, current: { time: [], tools: [], models: [] } };

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("stored", {
    from: report.from,
    to: report.to,
    scope: report.scope,
    overview: { ...overview, current },
    turns: empty,
    tools: empty,
    skills: [],
  });

  assert.equal(
    page.query(Locator.text("No activity in this period. Try a longer date range.")),
    undefined,
  );
  page
    .loaded("overview", { ...overview, current })
    .loaded("insights", empty)
    .loaded("skills", { ...report, skills: [] })
    .loaded("tools", empty);

  assert.equal(page.all(HtmlLocator.role("link", { name: "Tools" })).length, 2);
  assert(page.query(HtmlLocator.role("link", { name: "Skills No skill loads in this period." })));
  assert(page.query(Locator.text("No activity in this period. Try a longer date range.")));
  assert(page.all(Locator.text("–")).length > 0);
});

test("the Skills preview shows an empty message for the current successful period", () => {
  const machine = MachineId.make("aaaaaaaa-0000-4000-8000-000000000001");
  const result = { ...report, scope: { ...report.scope, machine }, skills: [] };

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { machine } }),
  })
    .loaded("overview", { ...overview, scope: result.scope })
    .loaded("skills", result);

  const card = (name: string) => HtmlLocator.role("link", { name: `Skills ${name}` });

  assert(page.query(card("No skill loads match these filters.")));
  page.loaded("overview", { ...overview, scope: result.scope, uncounted: 1 });
  assert(page.query(card("Skill loads will appear as sessions are read.")));
  assert.equal(page.query(card("No skill loads match these filters.")), undefined);

  page.loaded("overview", { ...overview, scope: result.scope });
  page.loadFailed("skills", new StorageUnavailable());
  assert(page.query(card("Preview unavailable")));
  assert(page.query(Locator.text("Couldn’t refresh insights.")));
  assert(page.query(HtmlLocator.role("button", { name: "Try again" })));
  page.loaded("skills", result);
  page.props({ owner: "tester", route: AppRoute.Insights() });
  assert(page.query(Locator.attr("data-loading", "pane")));
  page.loadFailed("skills", new StorageUnavailable());
  assert(page.query(card("Preview unavailable")));
});

test("preset comparisons stay with the numbers and custom dates stay in the filter bar", () => {
  for (const [range, from, earlier] of [
    ["today", "2026-06-30", "yesterday"],
    ["week", "2026-06-24", "in the previous 7 days"],
    ["quarter", "2026-04-02", "in the previous 90 days"],
  ] as const) {
    const page = HtmlScene.start(InsightsView, {
      owner: "tester",
      route: AppRoute.Insights({ search: { range } }),
    }).loaded("overview", { ...overview, from, scope: { range } });

    assert.equal(tip(page.view, "19")?.hint, "10 " + earlier);
    assert.match(
      Scene.children(page.view).find((child) => child.key === "insights-filters")?.props,
      { status: { text: null, hint: null } },
    );
  }

  const dates = { from: "2026-12-01", to: "2026-12-14" };

  const custom = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: dates }),
  }).loaded("overview", { ...overview, ...dates, scope: { ...report.scope, ...dates } });

  assert.equal(tip(custom.view, "19")?.hint, "10 in the previous 14 days");
  assert.match(
    Scene.children(custom.view).find((child) => child.key === "insights-filters")?.props,
    { status: { text: null, hint: null }, period: { dates } },
  );
});

test("the Turns preview has its comparison period before other Overview reports arrive", () => {
  const model = { ...common, model: "orchard", cost: null, priced: 0, costliest: null };

  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights(),
  }).loaded("insights", {
    ...report,
    current: { ...report.current, models: [{ ...model, median: 2000 }] },
    previous: { ...report.previous, models: [model] },
  });

  assert.equal(tip(page.view, "2s · ↑ 100% · Codex")?.hint, "1s in the previous 30 days");
});

test("stored tools survive a failed refresh, give way to live results and clear on refusal", () => {
  const page = HtmlScene.start(InsightsView, {
    owner: "tester",
    route: AppRoute.Insights({ search: { tab: "tools" } }),
  });

  assert(page.query(Locator.attr("data-loading", "pane")));
  page.loaded("stored", { from: report.from, to: report.to, scope: report.scope, tools: report });
  assert(page.query(Locator.text("Read")));
  assert(page.query(Locator.text("Refreshing insights")));
  page.loadFailed("insights", new StorageUnavailable());
  assert(page.query(Locator.text("Read")));
  assert(page.query(Locator.text("Couldn’t refresh insights.")));
  page.loaded("insights", {
    ...report,
    current: { ...report.current, tools: [{ ...common, tool: "Write" }] },
  });
  page.loadFailed("stored", new StorageUnavailable());
  assert.equal(page.query(Locator.text("Couldn’t refresh insights.")), undefined);
  assert(page.query(Locator.text("Write")));
  assert.equal(page.query(Locator.text("Read")), undefined);
  assert.equal(page.query(Locator.text("Refreshing insights")), undefined);
  page.loadFailed("insights", new Denied());
  assert.equal(page.query(Locator.text("Write")), undefined);
  assert.equal(page.query(Locator.text("Read")), undefined);
});

test("the first overview has a loading state and its stored parts share one refresh indicator", () => {
  const page = HtmlScene.start(InsightsView, { owner: "tester", route: AppRoute.Insights() });
  assert(page.query(Locator.attr("data-loading", "pane")));
  page.loaded("stored", {
    from: report.from,
    to: report.to,
    scope: report.scope,
    overview,
    tools: report,
    turns: report,
    skills: [],
  });
  assert.equal(page.all(Locator.text("Refreshing insights")).length, 1);
  assert(page.query(Locator.text("Tool calls")));
  assert.equal(page.query(Locator.attr("data-loading", "pane")), undefined);
});

test("switching periods hides the previous dates, links and figures until matching results arrive", () => {
  const page = HtmlScene.start(InsightsView, { owner: "tester", route: AppRoute.Insights() })
    .loaded("overview", overview)
    .loaded("tools", report);

  page.props({ owner: "tester", route: AppRoute.Insights({ search: { range: "today" } }) });
  assert(page.query(Locator.attr("data-loading", "pane")));
  assert.equal(page.query(Locator.text("Tool calls")), undefined);
  assert.equal(page.query(HtmlLocator.role("link", { name: "Usage" })), undefined);
});
