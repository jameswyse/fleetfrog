import { Array, DateTime, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, machine, repository } from "../actions/testActionTargets.ts";
import { live as liveFleet, testPreferences } from "../fleet/testFleet.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { projectId, snapshot } from "../projects/testProjects.ts";
import { backFrom } from "../sessions/sessionOrigin.ts";
import { Today } from "../sessions/sessionQueries.ts";
import { testSessionHub } from "../sessions/testSessions.ts";
import { ReadActionsUsage } from "./readActionsUsage.ts";
import { ReadUsage } from "./readUsage.ts";
import { money, percent, wholeNumber } from "./usageLabels.ts";
import { UsageView } from "./UsagePage.ts";

import type { HubState } from "#/rpc/Hub.ts";
import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import type { Snapshot } from "../projects/directoryModel.ts";
import type { UsagePeriod } from "./usageView.ts";

const orchard = {
  ...snapshot,
  projects: snapshot.projects.filter((project) => project.projectId === projectId),
};

const counts = {
  sessions: 2,
  input: 5,
  cacheRead: 90,
  cacheWrite: 0,
  output: 5,
  reasoning: null,
  cost: 12.5,
  cacheSaving: 40,
  cacheHitRate: 90 / 95,
  unpriced: 0,
};

const groupIds = {
  project: projectId,
  repository: null,
  branch: null,
  model: "swift",
  machine: null,
  agent: "codex",
  day: null,
  type: "input",
  speed: "fast",
};

function report(by: UsageGrouping): Omit<UsagePeriod, "scope"> {
  return {
    from: "2026-03-30",
    to: "2026-04-01",
    by,
    total: counts,
    agents: [{ ...counts, id: "codex" }],
    groups: [{ ...counts, id: groupIds[by] }],
    series: [{ start: "2026-03-31", id: groupIds[by], tokens: 100, cost: 12.5, unpriced: 0 }],
    topSessions: { cost: [], tokens: [] },
    uncounted: 0,
    claudeUsageMayBeIncompleteBefore: null,
  };
}

const UsageRoute = AppRoute.subset(["Usage", "Project"]);
const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: UsageRoute } });

const RoutedUsage = Html.component({
  name: "RoutedUsage",
  props: Schema.Struct({ route: UsageRoute }),
  model: UsageRoute,
  message: Message,
}).make({
  init: ($) => $.set($.props.route),
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(UsageRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) => UsageView(h, { props: { owner: "tester", route, admin: true } }),
});

const loadingFleet = (repositories: boolean): Stream.Stream<HubState> =>
  repositories
    ? Stream.make({ status: "Connecting" as const, snapshot: null }).pipe(
        Stream.concat(
          Stream.fromEffect(Effect.delay(Effect.succeed(liveFleet(fleet)), "1 second")),
        ),
      )
    : Stream.make(liveFleet({ ...fleet, repositories: [] }));

const openRoute = Effect.fnUntraced(function* (
  route: typeof UsageRoute.Type,
  usage: Layer.Layer<Layer.Success<typeof ReadUsage.layer>>,
  directory: Snapshot | null = orchard,
  hub?: Stream.Stream<HubState>,
  actions: Layer.Layer<Layer.Success<typeof ReadActionsUsage.layer>> = ReadActionsUsage.toLayer(
    () => Effect.succeed({ today: "2026-04-01", result: null }),
  ),
) {
  const preferences = yield* testPreferences;
  const history = Router.memoryHistory(AppRoute.print(route));

  const context = yield* Layer.build(
    Layer.mergeAll(
      usage,
      actions,
      LiveProjects.toLayer(() =>
        (directory === null ? Stream.empty : Stream.make(directory)).pipe(
          Stream.concat(Stream.never),
        ),
      ),
      LiveFleet.toLayer(({ repositories }) => hub ?? loadingFleet(repositories === true)),
      CurrentSession.toLayer(() =>
        Stream.make({
          _tag: "Open",
          preferences: defaultPreferences,
          repositoryLayout: unsavedRepositoryLayout,
        }),
      ),
      Reactivity.layer,
      Today.toLayer(() =>
        Stream.make({ today: "2026-04-01", zone: DateTime.zoneMakeOffset(0) }).pipe(
          Stream.concat(Stream.never),
        ),
      ),
      SavePreference.layer.pipe(Layer.provideMerge(preferences.layer)),
      Router.memory({ ...routing, history }),
    ),
  );

  const play = yield* HtmlPlay.make(RoutedUsage, { route }).pipe(Effect.provide(context));

  return { play, history, saves: preferences.saves };
});

const openPage = (
  read: (args: {
    readonly by: UsageGrouping;
    readonly project?: string | null;
  }) => Effect.Effect<Omit<UsagePeriod, "scope">, ClientError>,
) =>
  openRoute(
    AppRoute.Usage(),
    ReadUsage.toLayer(({ owner: _, by, ...scope }) =>
      Effect.map(read({ by, ...scope }), (period) => ({ ...period, scope })),
    ),
  );

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const showTokens = button(/^Tokens/).pipe(
  Locator.inside(HtmlLocator.role("group", { name: "Show in chart" })),
);

const grouping = HtmlLocator.role("combobox", { name: "Group by" });

const dates = HtmlLocator.role("form", { name: "Custom dates" });

const openFilter = Effect.fnUntraced(function* (
  play: Effect.Success<ReturnType<typeof openPage>>["play"],
  name: string,
) {
  yield* play.click(button("Filters"));
  yield* play.click(button(name));
});

const column = (name: string) => HtmlLocator.role("columnheader", { name });

const openActions = (actions?: Layer.Layer<Layer.Success<typeof ReadActionsUsage.layer>>) =>
  openRoute(
    AppRoute.Usage({ search: { source: "actions", range: "today" } }),
    ReadUsage.toLayer(({ owner: _, by, ...scope }) => Effect.succeed({ ...report(by), scope })),
    orchard,
    undefined,
    actions,
  );

test(
  "changing the Actions period hides the previous report until the new one arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const today = "2026-04-01";

      const { play } = yield* openActions(
        ReadActionsUsage.toLayer(({ range }) => {
          if (!range) {
            return Effect.succeed({ today, result: "Available" as const });
          }

          if (range !== "today") {
            return Effect.never;
          }

          return Effect.succeed({
            today,
            result: {
              from: today,
              to: today,
              minutes: 0,
              grossAmount: 0,
              discountAmount: 0,
              netAmount: 0,
              partial: false,
              repositories: [],
              days: [],
            },
          });
        }),
      );

      const empty = Locator.text("No runner minutes in this period.");
      yield* play.expect(empty).toExist();
      yield* play.click(button("7d, Last 7 days"));
      yield* play.expect(Locator.text("Loading runner costs…")).toExist();
      assert.equal(play.root.query(empty), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an Actions link shows an error without disclosing billing or showing agent costs during an outage",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openActions(
        ReadActionsUsage.toLayer(() =>
          Effect.succeed({ today: "2026-04-01", result: "Unavailable" as const }),
        ),
      );

      yield* play
        .expect(
          Locator.and(
            HtmlLocator.role("alert"),
            Locator.text("Unable to load usage. Try again later."),
          ),
        )
        .toExist();
      assert.equal(
        play.root.query(HtmlLocator.role("region", { name: "Usage overview" })),
        undefined,
      );
      assert.equal(play.root.query(Locator.text("GitHub Actions")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to Actions without billing access only shows coding agent usage",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openActions();

      yield* play.expect(HtmlLocator.role("region", { name: "Usage overview" })).toExist();
      assert.equal(play.root.query(Locator.text("GitHub Actions")), undefined);
      assert.equal(play.root.query(Locator.text("Coding agents")), undefined);
      assert.equal(play.root.query(Locator.text("Runner cost")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "waiting for project usage only shows a loader inside the tab",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRoute(
        AppRoute.Project({ params: { projectId }, search: { tab: "usage" } }),
        ReadUsage.toLayer(() => Effect.never),
      );

      yield* play.expect(Locator.attr("data-loading", "pane")).toExist();
      assert.equal(play.root.query(Locator.attr("data-loading", "page")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing a project shows its models, and Back returns to every project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      yield* play.click(button("Show only Orchard"));
      yield* play.expect(button("Show only swift")).toExist();
      yield* play.expect(button("Remove filter: Orchard, project")).toExist();
      yield* play.expect(HtmlLocator.role("heading", { name: "Usage" })).toBeFocused();

      history.go(-1);
      yield* play.expect(button("Show only Orchard")).toExist();
      assert.equal(play.root.query(button("Remove filter: Orchard, project")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const openNamedGroups = () => {
  const ids = {
    ...groupIds,
    repository: repository.key,
    branch: `${repository.key}:feat/gates`,
    machine: machine.id,
  };

  const pullRequest = { number: 12, url: "https://github.com/acme/shop/pull/12" };

  return openPage(({ by }) =>
    Effect.succeed({
      ...report(by),
      groups: [
        { ...counts, id: ids[by], ...(by === "branch" && { pullRequest }) },
        ...(by === "branch" ? [{ ...counts, id: null }] : []),
      ],
    }),
  );
};

test(
  "grouping usage by branch links each branch's pull request, and choosing the branch shows only its usage",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openNamedGroups();

      yield* play.change(grouping, "branch");
      yield* TestClock.adjust("1 second");
      assert(play.root.query(button("Show only Unknown branch")));

      const branchPage = history.entries();
      yield* play.click(HtmlLocator.role("link", { name: "#12 (opens in a new tab)" }));
      yield* play.expectIgnored();
      assert.deepEqual(history.entries(), branchPage);

      yield* play.click(button("Show only feat/gates · shop"));
      yield* play.expect(button("Remove filter: Branch feat/gates · shop")).toExist();
      yield* play.expect(button("Show only swift")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "grouping usage by repository shows the label from Repos",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openNamedGroups();

      yield* play.change(grouping, "repository");
      yield* TestClock.adjust("1 second");
      assert(play.root.query(button("Show only shop")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "machines are named before the repository names load",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openNamedGroups();

      yield* openFilter(play, "Machine");
      yield* play.expect(button(machine.info.hostname)).toExist();
      yield* play.click(button("Machine, back to all filters"));
      yield* play.click(button("Repository"));
      yield* TestClock.adjust("1 second");
      assert(play.root.query(button("shop")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link filtered by repository shows the Repos label",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRoute(
        AppRoute.Usage({ search: { repository: repository.key } }),
        ReadUsage.toLayer(({ owner: _, by, ...scope }) => Effect.succeed({ ...report(by), scope })),
      );

      yield* TestClock.adjust("1 second");
      assert(play.root.query(button("Remove filter: shop, repository")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "work outside a repository can be shown on its own, with a link that keeps it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      yield* play.change(grouping, "repository");
      yield* play.click(button("Show only No repository"));
      yield* play.expect(button("Remove filter: No repository, repository")).toExist();
      yield* play.expect(button("Show only swift")).toExist();
      assert.equal(history.entries().at(-1), "/usage?by=model&range=month&repository=none");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the sessions behind the usage are ranked by what the chart shows, and open their conversation",
  testEffect(() =>
    Effect.gen(function* () {
      const session = {
        project: projectId,
        machine: "0f8f5c5e-3c61-4f0f-9a86-0a5b7c1d2e3f",
        agent: "codex",
        unpriced: 0,
      } as const;

      const pricey = {
        ...session,
        session: SessionId.make("6a1f0f52-6f0b-4a53-9c1e-0d7d3b1f2a10"),
        title: "Prune the orchard",
        tokens: 20,
        cost: 10,
        wholeCost: { known: 12.4, complete: true },
      };

      const lengthy = {
        ...session,
        session: SessionId.make("6a1f0f52-6f0b-4a53-9c1e-0d7d3b1f2a11"),
        title: null,
        tokens: 80,
        cost: 2.5,
        wholeCost: { known: 2.5, complete: true },
      };

      const partlyPriced = {
        ...session,
        session: SessionId.make("6a1f0f52-6f0b-4a53-9c1e-0d7d3b1f2a12"),
        title: "Water the orchard",
        tokens: 5,
        cost: 1.25,
        wholeCost: { known: 1.25, complete: false },
      };

      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          topSessions: { cost: [pricey, lengthy, partlyPriced], tokens: [lengthy, pricey] },
        }),
      );

      const links = HtmlLocator.role("link", { name: /Orchard · Codex on/ });

      const ranked = () =>
        play.root.all(links).map(({ attrs }) => {
          const route = Option.getOrThrow(AppRoute.parse(attrs?.href ?? ""));
          assert(route._tag === "Session");
          assert.equal(route.search.from, "usage");

          return route.params.session;
        });

      const paths = [pricey.session, lengthy.session];

      const largestShare = Locator.text(percent.format(0.8));
      const byCost = HtmlLocator.role("link", { name: /Prune the orchard/ });
      const byTokens = HtmlLocator.role("link", { name: /No opening prompt/ });

      yield* play.expect(Locator.text(money(10)).pipe(Locator.inside(byCost))).toExist();
      assert.deepEqual(ranked(), [...paths, partlyPriced.session]);
      yield* play.expect(largestShare.pipe(Locator.inside(byCost))).toExist();
      yield* play
        .expect(Locator.text(`${money(12.4)} in all`).pipe(Locator.inside(byCost)))
        .toExist();
      yield* play
        .expect(
          Locator.text(`At least ${money(1.25)}+ in all`).pipe(
            Locator.inside(HtmlLocator.role("link", { name: /Water the orchard/ })),
          ),
        )
        .toExist();
      assert.equal(play.root.all(Locator.text(" in all")).length, 2);

      yield* play.click(showTokens);
      yield* play
        .expect(Locator.text(wholeNumber.format(80)).pipe(Locator.inside(byTokens)))
        .toExist();
      yield* play.expect(largestShare.pipe(Locator.inside(byTokens))).toExist();
      assert.deepEqual(ranked(), paths.toReversed());
      assert.equal(play.root.query(Locator.text(" in all")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed read says so and offers another try",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const { play } = yield* openPage(({ by }) =>
        Effect.suspend(() =>
          reads++ === 0 ? Effect.fail(new ProjectsUnavailable()) : Effect.succeed(report(by)),
        ),
      );

      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* play.expect(HtmlLocator.role("table")).toBeAbsent();
      yield* play.click(button("Try again"));
      yield* play.expect(HtmlLocator.role("table")).toExist();
      assert.equal(play.root.query(HtmlLocator.role("alert")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing another range after a failed read keeps the toolbar in use while usage loads",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const { play } = yield* openPage(() =>
        Effect.suspend(() =>
          reads++ === 0 ? Effect.fail(new ProjectsUnavailable()) : Effect.never,
        ),
      );

      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* play.click(button("Custom"));
      yield* play.expect(HtmlLocator.label("From")).toHaveValue("2026-03-03");
      yield* play.click(button("7d, Last 7 days"));
      yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      yield* play.expect(Locator.text("Loading usage…")).toExist();
      assert.equal(play.root.query(Locator.attr("data-loading", "page")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { reason, error, tables, notices } of [
  { reason: "fails keeps the figures", error: new ProjectsUnavailable(), tables: 1, notices: 1 },
  { reason: "the hub refuses removes them", error: new Denied(), tables: 0, notices: 0 },
]) {
  test(
    `a refresh that ${reason}`,
    testEffect(() =>
      Effect.gen(function* () {
        let reads = 0;

        const { play } = yield* openPage(({ by }) =>
          Effect.suspend(() => (reads++ === 0 ? Effect.succeed(report(by)) : Effect.fail(error))),
        );

        yield* play.expect(HtmlLocator.role("table")).toExist();

        yield* TestClock.adjust("5 minutes");
        yield* TestHost.settle;
        assert.equal(play.root.all(HtmlLocator.role("table")).length, tables);
        assert.equal(play.root.all(Locator.text("Couldn’t refresh usage.")).length, notices);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "each option chosen is saved on its own, and choosing a row or a custom range isn't",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history, saves } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      yield* play.click(button("30d, Last 30 days"));
      assert.deepEqual(yield* Queue.take(saves), { usage: { range: "month" } });
      yield* play.click(button("7d, Last 7 days"));
      assert.deepEqual(yield* Queue.take(saves), { usage: { range: "week" } });

      yield* play.click(showTokens);
      assert.deepEqual(yield* Queue.take(saves), { usage: { measure: "tokens" } });

      yield* play.click(button("Output"));
      assert.deepEqual(yield* Queue.take(saves), {
        usage: { sort: { by: "output", descending: true } },
      });

      yield* play.change(grouping, "agent");
      assert.deepEqual(yield* Queue.take(saves), { usage: { by: "agent", sort: null } });
      assert.equal(history.entries().at(-1), "/usage?by=agent&measure=tokens&range=week");

      yield* play.click(button("Show only Codex"));
      yield* play.expect(button("Remove filter: Codex, provider")).toExist();
      yield* play.click(button("Custom"));
      yield* play.change(HtmlLocator.label("From"), "2026-01-20");
      yield* play.submit(dates);
      yield* play.expect(button(/custom dates$/)).toExist();
      assert.equal(yield* Queue.size(saves), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "moving an extra column moves it in the table, and Reset columns brings back every column in order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saves } = yield* openPage(({ by }) => Effect.succeed(report(by)));
      const savings = button("Move Cache savings");

      const extras = () =>
        play.root
          .all(HtmlLocator.role("columnheader"))
          .map(Locator.textOf)
          .filter((name) => /^(Input|Cache|Output|Reasoning)/.test(name));

      yield* play.click(button("View options"));
      assert.equal(play.root.get(button("Reset columns")).attrs?.["aria-disabled"], "true");
      yield* play.click(HtmlLocator.role("checkbox", { name: "Reasoning" }));
      yield* play.click(savings);
      yield* play.keydown(savings, "Home");
      yield* play.click(savings);
      yield* play.click(button("Apply"));
      assert.deepEqual(extras(), [
        "Cache savings",
        "Input",
        "Cache read",
        "Cache write",
        "Output",
        "Cache hit rate",
      ]);

      yield* play.click(button("View options"));
      yield* play.click(button("Reset columns"));
      yield* play.click(button("Apply"));
      assert.deepEqual(extras(), [
        "Input",
        "Cache read",
        "Cache write",
        "Output",
        "Reasoning",
        "Cache hit rate",
        "Cache savings",
      ]);
      assert.deepEqual((yield* Queue.takeAll(saves)).at(-1), {
        usage: {
          columns: [
            "input",
            "cacheRead",
            "cacheWrite",
            "output",
            "reasoning",
            "cacheHitRate",
            "cacheSaving",
          ],
          columnOrder: [],
        },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "removing the only filter from a link keeps the 30 days it showed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openRoute(
        AppRoute.Usage({ search: { agent: "codex" } }),
        ReadUsage.toLayer(({ owner: _, by, ...scope }) => Effect.succeed({ ...report(by), scope })),
      );

      yield* play.click(button("Remove filter: Codex, provider"));
      yield* play.expect(button("Remove filter: Codex, provider")).toBeAbsent();
      assert.deepEqual(history.entries(), ["/usage?range=month"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "every token column starts shown, and changing them saves the whole choice, even an empty one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saves } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      const checkbox = (name: string) => HtmlLocator.role("checkbox", { name });

      const others = [
        "Input",
        "Cache read",
        "Cache write",
        "Output",
        "Cache hit rate",
        "Cache savings",
      ];

      for (const name of [...others, "Reasoning"]) {
        yield* play.expect(column(name)).toExist();
      }

      yield* play.expect(Locator.text("Not reported")).toExist();
      yield* play.click(button("View options"));
      yield* play.click(checkbox("Reasoning"));
      yield* play.click(button("Apply"));
      yield* play.expect(column("Reasoning")).toBeAbsent();
      assert.deepEqual(yield* Queue.take(saves), {
        usage: {
          columns: ["input", "cacheRead", "cacheWrite", "output", "cacheHitRate", "cacheSaving"],
        },
      });

      for (const name of others) {
        yield* play.click(button("View options"));
        yield* play.click(checkbox(name));
        yield* play.click(button("Apply"));
        yield* play.expect(column(name)).toBeAbsent();
      }

      assert.deepEqual((yield* Queue.takeAll(saves)).at(-1), {
        usage: { columns: [] },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the table on the page can be downloaded as a CSV file",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      yield* play.change(grouping, "agent");
      yield* play.click(button("Export CSV"));
      yield* TestHost.settle;
      const [file] = yield* TestFiles.downloads;
      assert(file);
      assert.equal(file.name, "usage-by-provider-2026-03-30-to-2026-04-01.csv");
      assert.match(
        yield* HtmlFiles.readAsText(file),
        /^"Codex",2,5,90,0,5,,100,0,12\.5,40,94\.73684210526315\r$/mu,
      );
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestFiles.layer))),
  ),
);

test(
  "choosing a row while another grouping loads filters by what the row showed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by, project }) =>
        by === "day" && project === undefined ? Effect.never : Effect.succeed(report(by)),
      );

      yield* play.change(grouping, "day");
      yield* play.click(button("Show only Orchard"));
      yield* play.expect(button("Remove filter: Orchard, project")).toExist();
      assert(play.root.query(button("Show only swift")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a custom range starts from the days shown, and applies once both ends are in order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openPage(({ by }) => Effect.succeed(report(by)));
      const from = HtmlLocator.label("From");
      const to = HtmlLocator.label("To");
      const reversed = Locator.text("Choose an end date on or after the start.");

      yield* play.click(button("Custom"));
      yield* play.expect(from).toHaveValue("2026-03-03");
      yield* play.expect(from).toBeFocused();
      yield* play.expect(from).toHaveAttribute("min", "2000-01-01");
      yield* play.expect(to).toHaveValue("2026-04-01");
      yield* play.expect(to).toHaveAttribute("max", "2999-12-31");

      yield* play.change(to, "2026-02-01");
      yield* play.expect(reversed).toBeAbsent();
      yield* play.submit(dates);
      yield* play.expect(reversed).toExist();
      yield* play.expect(to).toBeFocused();
      assert.deepEqual(history.entries(), ["/usage"]);

      yield* play.change(from, "2026-01-20");
      yield* play.expect(reversed).toBeAbsent();
      yield* play.submit(dates);
      yield* play.expect(dates).toBeAbsent();
      yield* play.expect(button(/custom dates$/)).toBeFocused();
      assert.equal(history.entries().at(-1), "/usage?from=2026-01-20&to=2026-02-01");

      yield* play.click(button(/custom dates$/));
      yield* play.change(to, "2026-03-01");
      yield* play.click(button("Cancel"));
      yield* play.expect(button(/custom dates$/)).toBeFocused();
      assert.equal(history.entries().at(-1), "/usage?from=2026-01-20&to=2026-02-01");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter reads its choices when it opens, and says when they fail to load",
  testEffect(() =>
    Effect.gen(function* () {
      const reads: Array<UsageGrouping> = [];

      const { play } = yield* openPage(({ by }) =>
        Effect.suspend(() => {
          reads.push(by);

          return by === "model"
            ? Effect.never
            : by === "repository"
              ? Effect.fail(new ProjectsUnavailable())
              : Effect.succeed(report(by));
        }),
      );

      yield* play.click(button("Filters"));
      assert.deepEqual(reads, ["project"]);

      yield* play.click(button("Model"));
      yield* play.expect(Locator.text("Loading…")).toExist();
      assert.deepEqual(reads, ["project", "model"]);

      yield* play.click(button("Model, back to all filters"));
      yield* play.click(button("Repository"));
      yield* play.expect(Locator.text("Unable to load repositories.")).toExist();
      yield* play
        .expect(HtmlLocator.role("searchbox", { name: "Find a repository" }))
        .toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the project filter says its choices are still loading until the projects arrive",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRoute(
        AppRoute.Usage(),
        ReadUsage.toLayer(() => Effect.never),
        null,
      );

      yield* openFilter(play, "Project");
      yield* play.expect(Locator.text("Loading…")).toExist();
      assert(play.root.query(button("No project")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "figures dim and can't be downloaded while another period's load, but not while the same ones refresh",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const { play } = yield* openPage(({ by }) =>
        Effect.suspend(() => (reads++ === 0 ? Effect.succeed(report(by)) : Effect.never)),
      );

      const figures = HtmlLocator.role("table");
      const outdated = Locator.attr("aria-busy", "true");
      const download = button("Export CSV");

      yield* play.expect(figures).toExist();
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert.equal(reads, 2);
      assert.equal(play.root.query(outdated), undefined);
      yield* play.expect(download).toBeDisabled(false);

      yield* play.click(button("7d, Last 7 days"));
      yield* play.expect(figures.pipe(Locator.inside(outdated))).toExist();
      yield* play
        .expect(Locator.and(HtmlLocator.role("status"), Locator.text("2 sessions · ")))
        .toHaveAttribute("aria-busy", "true");
      yield* play.expect(download).toBeDisabled();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an empty report dims while a filter is removed, until the new report arrives",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 3, 1));
      const hub = yield* testSessionHub;

      const { play } = yield* openRoute(
        AppRoute.Usage({ search: { agent: "codex" } }),
        ReadUsage.layer.pipe(Layer.provide(hub.layer)),
      );

      const outdated = Locator.attr("aria-busy", "true");

      yield* play.expect(Locator.text("No usage matches these filters")).toExist();
      assert(play.root.query(button("Remove filter: Codex, provider")));
      assert.equal(play.root.query(outdated), undefined);

      const { release } = yield* hub.hold("Usage");
      yield* play.click(button("Clear filters"));
      yield* play
        .expect(Locator.text("No usage recorded in this period").pipe(Locator.inside(outdated)))
        .toExist();

      yield* release;
      yield* play.expect(outdated).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the cache hit rate stays the same for cost and tokens, and sorts missing reads below zero",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saves } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          groups: [
            { ...counts, id: null, cacheHitRate: null, cost: 10 },
            { ...counts, id: projectId, cacheHitRate: 0, cost: 2.5 },
          ],
        }),
      );

      const overview = HtmlLocator.role("region", { name: "Usage overview" });
      const rate = Locator.text(percent.format(90 / 95)).pipe(Locator.inside(overview));
      yield* play.expect(rate).toExist();
      yield* play.click(button("Cache hit rate"));
      assert.deepEqual(yield* Queue.take(saves), {
        usage: { sort: { by: "cacheHitRate", descending: true } },
      });
      assert.deepEqual(play.root.all(button(/^Show only/)).map(Locator.textOf), [
        "Orchard",
        "No project",
      ]);
      yield* play.expect(HtmlLocator.role("cell", { name: percent.format(0) })).toExist();
      yield* play.click(showTokens);
      yield* play.expect(rate).toExist();
      yield* play.expect(Locator.text("Read from cache")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the page opens on cost, and choosing Tokens charts those and shares by them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          groups: [
            { ...counts, id: projectId, cost: 10 },
            { ...counts, id: null, cost: 2.5 },
          ],
        }),
      );

      const chart = (name: string) => HtmlLocator.role("figure", { name });

      yield* play.expect(chart("Daily cost")).toExist();
      yield* play.expect(HtmlLocator.role("cell", { name: percent.format(0.8) })).toExist();

      yield* play.click(showTokens);
      yield* play.expect(chart("Daily tokens")).toExist();
      yield* play.expect(HtmlLocator.role("cell", { name: percent.format(0.8) })).toBeAbsent();
      assert.equal(history.entries().at(-1), "/usage?measure=tokens&range=month");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "providers are listed by the measure on show, highest first, and equal ones by name",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          agents: [
            { ...counts, id: "codex", cost: 1, input: 500 },
            { ...counts, id: "claude-code", cost: 8, input: 10 },
            { ...counts, id: "antigravity", cost: 1, input: 900 },
          ],
        }),
      );

      const names = ["Antigravity", "Claude", "Codex"];

      const providers = () =>
        play.root
          .all(
            HtmlLocator.role("listitem").pipe(
              Locator.inside(HtmlLocator.role("region", { name: "Usage overview" })),
            ),
          )
          .flatMap((row) => names.find((name) => Locator.textOf(row).startsWith(name)) ?? []);

      yield* play.expect(HtmlLocator.role("figure", { name: "Daily cost" })).toExist();
      assert.deepEqual(providers(), ["Claude", "Antigravity", "Codex"]);

      yield* play.click(showTokens);
      yield* play.expect(HtmlLocator.role("figure", { name: "Daily tokens" })).toExist();
      assert.deepEqual(providers(), ["Antigravity", "Codex", "Claude"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a model without a price is unpriced rather than free, and a cost that leaves it out is a minimum",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          total: { ...counts, unpriced: 30 },
          agents: [
            { ...counts, id: "claude-code" },
            { ...counts, id: "codex", cost: null, cacheSaving: null, unpriced: 30 },
          ],
          groups: [
            { ...counts, id: projectId, cost: 3.556, unpriced: 20 },
            { ...counts, id: null, cost: null, cacheSaving: null, unpriced: 30 },
          ],
        }),
      );

      yield* play.expect(HtmlLocator.role("cell", { name: `At least ${money(3.55)}` })).toExist();
      yield* play.expect(HtmlLocator.role("cell", { name: "Unpriced" })).toExist();
      assert.equal(play.root.query(Locator.text("0.0%", { exact: true })), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "when nothing has a price the page shows tokens and lists the largest first",
  testEffect(() =>
    Effect.gen(function* () {
      const free = { ...counts, cost: null, cacheSaving: null, unpriced: 100 };

      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          total: free,
          groups: [
            { ...free, id: null, input: 0 },
            { ...free, id: projectId },
          ],
        }),
      );

      yield* play.expect(HtmlLocator.role("figure", { name: "Daily tokens" })).toExist();
      assert(play.root.query(button(/^Estimated API cost.*Unpriced$/)));
      assert.deepEqual(play.root.all(button(/^Show only/)).map(Locator.textOf), [
        "Orchard",
        "No project",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the machine filter leaves out machines without sessions, except those the period still counts",
  testEffect(() =>
    Effect.gen(function* () {
      const former = "2c9f1c58-0000-4000-8000-6a1f5a0e7d42";
      const off = { repositories: true, sessions: false };

      const { play } = yield* openRoute(
        AppRoute.Usage(),
        ReadUsage.toLayer(({ owner: _, by, ...scope }) =>
          Effect.succeed({
            ...report(by),
            ...(by === "machine" && { groups: [{ ...counts, id: former }] }),
            scope,
          }),
        ),
        {
          ...orchard,
          machines: [
            {
              machineId: "5e0c7a34-0000-4000-8000-7d3b9f1a2c60",
              label: "Studio",
              features: { repositories: true, sessions: true },
            },
            { machineId: former, label: "Former", features: off },
            { machineId: "91b7d6f4-0000-4000-8000-0c2e4b8a5d10", label: "Server", features: off },
          ],
        },
      );

      yield* openFilter(play, "Machine");
      yield* play.expect(button("Former")).toExist();
      yield* play.expect(button("Studio")).toExist();
      assert.equal(play.root.query(button("Server")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long table shows its largest groups first and the rest on request, with a total for them all",
  testEffect(() =>
    Effect.gen(function* () {
      const groups = Array.makeBy(150, (index) => ({
        ...counts,
        id: `swift-${index}`,
        cost: index,
      }));

      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({ ...report(by), groups: by === "model" ? groups : report(by).groups }),
      );

      yield* play.change(grouping, "model");
      yield* play.expect(button("Show only swift-149")).toExist();
      yield* play.expect(button("Show only swift-50")).toExist();
      yield* play.expect(button("Show only swift-49")).toBeAbsent();

      yield* play.click(button("Show more, 50 left"));
      assert(play.root.query(button("Show only swift-0")));
      yield* play.expect(button(/^Show more/)).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "fast usage offers Speed and saves the choice, and Type hides the repeated token columns",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saves } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          hasFast: by !== "speed",
        }),
      );

      yield* play.expect(HtmlLocator.role("option", { name: "Speed" })).toExist();
      yield* play.change(grouping, "speed");
      assert.deepEqual(yield* Queue.take(saves), { usage: { by: "speed", sort: null } });
      yield* play.expect(column("Speed")).toExist();
      yield* play.expect(HtmlLocator.role("option", { name: "Speed" })).toExist();
      yield* play.change(grouping, "type");
      assert.deepEqual(yield* Queue.take(saves), { usage: { by: "type", sort: null } });
      yield* play.expect(column("Type")).toExist();
      yield* play.expect(column("Cache hit rate")).toBeAbsent();
      yield* play.expect(column("Input")).toBeAbsent();
      yield* play.expect(button("Show only Input")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Type offers CSV without editing the extra columns saved for Project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) => Effect.succeed(report(by)));
      const view = button("View options");

      yield* play.click(view);
      yield* play.click(HtmlLocator.role("checkbox", { name: "Reasoning" }));
      yield* play.click(button("Apply"));
      yield* play.change(grouping, "type");
      yield* play.expect(view).toBeAbsent();
      yield* play.click(button("Export CSV"));
      yield* TestHost.settle;
      const [file] = yield* TestFiles.downloads;
      assert.equal(file?.name, "usage-by-type-2026-03-30-to-2026-04-01.csv");
      yield* play.expect(HtmlLocator.role("checkbox", { name: "Reasoning" })).toBeAbsent();
      yield* play.expect(button("Reset columns")).toBeAbsent();
      yield* play.expect(button("Apply")).toBeAbsent();
      yield* play.change(grouping, "project");
      yield* play.expect(column("Input")).toExist();
      yield* play.expect(column("Reasoning")).toBeAbsent();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestFiles.layer))),
  ),
);

test(
  "Usage offers Type but hides Speed without fast responses",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) => Effect.succeed(report(by)));

      const names = (locator: Locator.Locator) => play.root.all(locator).map(Locator.textOf);

      yield* play.expect(button("Show only Orchard")).toExist();
      assert.deepEqual(names(HtmlLocator.role("option")), [
        "Provider",
        "Model",
        "Project",
        "Repository",
        "Branch",
        "Machine",
        "Day",
        "Type",
      ]);

      yield* play.click(button("Filters"));
      assert.deepEqual(
        names(button(/./).pipe(Locator.inside(HtmlLocator.role("group", { name: "Filter by" })))),
        ["Provider", "Model", "Project", "Repository", "Machine"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the Usage tab starts on this project's models, keeps its scope through filters and leaves the main page settings alone",
  testEffect(() =>
    Effect.gen(function* () {
      const reads: Array<{ by: UsageGrouping; scope: UsagePeriod["scope"] }> = [];

      const { play, history, saves } = yield* openRoute(
        AppRoute.Project({ params: { projectId }, search: { tab: "usage" } }),
        ReadUsage.toLayer(({ owner: _, by, ...scope }) => {
          reads.push({ by, scope });

          return Effect.succeed({ ...report(by), scope });
        }),
      );

      yield* play.expect(button("Show only swift")).toExist();
      yield* play.expect(column("Cache hit rate")).toExist();
      assert.deepEqual(reads, [{ by: "model", scope: { range: "month", project: projectId } }]);
      yield* play.expect(HtmlLocator.role("option", { name: "Project" })).toBeAbsent();
      yield* play.click(button("Filters"));
      yield* play.expect(button("Project")).toBeAbsent();
      yield* play.click(button("Repository"));
      yield* TestHost.settle;
      assert.equal(reads.at(-1)?.by, "repository");
      yield* play.click(button("Filters"));
      yield* play.click(button("Show only swift"));
      yield* play.expect(button("Remove filter: swift, model")).toExist();
      assert.equal(reads.at(-1)?.by, "machine");
      yield* play.click(button("View options"));
      const main = play.root.get(HtmlLocator.role("link", { name: "Open Usage" }));
      assert.equal(
        main.attrs?.href,
        AppRoute.Usage.href({
          search: { by: "machine", model: "swift", project: projectId, range: "month" },
        }),
      );
      yield* play.click(button("Cancel"));
      yield* play.change(grouping, "type");
      assert.equal(
        play.root.get(HtmlLocator.role("link", { name: "Open Usage" })).attrs?.href,
        AppRoute.Usage.href({
          search: { by: "type", model: "swift", project: projectId, range: "month" },
        }),
      );
      yield* play.click(button("Remove filter: swift, model"));
      yield* play.expect(button("Filters")).toBeFocused();
      yield* play.change(grouping, "day");
      yield* TestHost.settle;
      assert.deepEqual(reads.at(-1), { by: "day", scope: { range: "month", project: projectId } });
      assert(reads.every(({ scope }) => scope.project === projectId));
      assert.match(history.entries().at(-1) ?? "", /tab=usage/);
      assert.equal(yield* Queue.size(saves), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const filteredReport = {
  range: "week",
  by: "machine",
  agent: "codex",
  measure: "tokens",
  sort: "input",
  order: "ascending",
} as const;

for (const source of [
  AppRoute.Project({ params: { projectId }, search: { tab: "usage", ...filteredReport } }),
  AppRoute.Usage({ search: { ...filteredReport, project: projectId } }),
]) {
  test(
    `a top session restores the filtered report on ${source._tag}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play } = yield* openRoute(
          source,
          ReadUsage.toLayer(({ owner: _, by, ...scope }) =>
            Effect.succeed({
              ...report(by),
              scope,
              topSessions: {
                cost: [],
                tokens: [
                  {
                    session: SessionId.make("6a1f0f52-6f0b-4a53-9c1e-0d7d3b1f2a10"),
                    title: "Test the pump",
                    project: projectId,
                    machine: machine.id,
                    agent: "codex",
                    unpriced: 0,
                    tokens: 20,
                    cost: 10,
                  },
                ],
              },
            }),
          ),
        );

        const link = play.root.get(HtmlLocator.role("link", { name: /Test the pump/ }));
        const route = Option.getOrThrow(AppRoute.parse(link.attrs?.href ?? ""));
        assert(route._tag === "Session");

        const back = backFrom({
          route,
          overview: AppRoute.Sessions(),
          library: AppRoute.Library(),
        });

        assert.deepEqual(back.route, source);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "hiding the sorted column keeps its name and direction visible",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(({ by }) =>
        Effect.succeed({
          ...report(by),
          groups: [
            { ...counts, id: projectId, sessions: 1, output: 4 },
            { ...counts, id: null, sessions: 2, output: 1 },
          ],
        }),
      );

      yield* play.click(button("Output"));
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("checkbox", { name: "Output" }));
      yield* play.click(button("Apply"));
      yield* play.expect(column("Output")).toBeAbsent();
      yield* play.expect(Locator.text("Sorted by Output, descending")).toExist();
      yield* play.focus(button("Sessions"));
      yield* play.click(button("Sessions"));
      yield* play.expect(button("Sessions")).toBeFocused();
      yield* play.expect(Locator.text("Sorted by Output, descending")).toBeAbsent();
      assert.equal(play.root.get(column("Sessions")).attrs?.["aria-sort"], "descending");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
