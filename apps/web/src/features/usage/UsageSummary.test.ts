import { Effect, Layer, Ref, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { UsageRead } from "@fleetfrog/protocol/domain/usage";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../fleet/testFleet.ts";
import { orchard, testSessionHub } from "../sessions/testSessions.ts";
import { usageCosting } from "./testUsage.ts";
import { UsageSummary } from "./UsageSummary.ts";

const project = ProjectId.make(orchard);
const ProjectRoute = AppRoute.subset(["Project"]);
const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: ProjectRoute } });

const RoutedSummary = Html.component({
  name: "RoutedSummary",
  props: Schema.Struct({ route: ProjectRoute }),
  model: ProjectRoute,
  message: Message,
}).make({
  init: ($) => $.props.route,
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(ProjectRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) => UsageSummary(h, { props: { owner: "tester", route, titleClass: "" } }),
});

const openSummary = Effect.fnUntraced(function* (
  hub: Effect.Success<typeof testSessionHub>["layer"],
) {
  const route = AppRoute.Project({ params: { projectId: project } });
  const history = Router.memoryHistory(AppRoute.print(route));

  const layer = Layer.mergeAll(
    hub,
    LiveFleet.toLayer(() => Stream.never),
    CurrentSession.toLayer(() => Stream.never),
    (yield* testPreferences).layer,
    Router.memory({ ...routing, history }),
  );

  const play = yield* HtmlPlay.make(RoutedSummary, { route }).pipe(
    Effect.provide(yield* Layer.build(layer)),
  );

  return { play, history };
});

test(
  "a project's summary reads only that project, and opens Usage on its models",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const { layer, requests, usage } = yield* testSessionHub;
      yield* Ref.set(usage, usageCosting({ "claude-opus-5-6": { "2026-09-01": 12.5 } }));

      const { play } = yield* openSummary(layer);

      yield* play.expect(HtmlLocator.role("figure", { name: "Daily cost" })).toExist();
      assert(play.root.all(Locator.text("$12.50", { exact: true })).length > 0);

      const [read] = requests.map(({ payload }) => Schema.decodeUnknownSync(UsageRead)(payload));
      assert.equal(read?.project, project);

      assert.equal(
        play.root.get(HtmlLocator.role("link", { name: "Open Usage" })).attrs?.href,
        AppRoute.Usage.href({ search: { project, by: "model" } }),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing Tokens charts them, replaces the address and carries over to Usage",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const { layer, usage } = yield* testSessionHub;
      yield* Ref.set(usage, usageCosting({ "claude-opus-5-6": { "2026-09-01": 12.5 } }));

      const { play, history } = yield* openSummary(layer);
      const tokensChart = HtmlLocator.role("figure", { name: "Daily tokens" });

      yield* play.expect(HtmlLocator.role("figure", { name: "Daily cost" })).toExist();
      yield* play.click(HtmlLocator.role("button", { name: /^Tokens/ }));
      yield* play.expect(tokensChart).toExist();
      assert.deepEqual(history.entries(), [`/projects/${project}?measure=tokens`]);

      assert.equal(
        play.root.get(HtmlLocator.role("link", { name: "Open Usage" })).attrs?.href,
        AppRoute.Usage.href({ search: { project, by: "model", measure: "tokens" } }),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without usage says so and links to Usage",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const { layer, requests } = yield* testSessionHub;

      const { play } = yield* openSummary(layer);

      yield* TestHost.settle;

      assert.equal(requests.length, 1);
      assert(play.root.query(Locator.text("No usage in the last 30 days.")));
      yield* play.expect(HtmlLocator.role("link", { name: "Open Usage" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project with an uncounted session warns about incomplete usage and links to Usage",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const { layer, usage } = yield* testSessionHub;
      yield* Ref.set(usage, { ...usageCosting({}), uncounted: 1 });

      const { play } = yield* openSummary(layer);

      yield* play.expect(HtmlLocator.role("link", { name: "Open Usage" })).toExist();
      assert(play.root.query(Locator.text("Usage for 1 session may be incomplete.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const unavailable = "Unable to load the latest usage.";
const outdated = HtmlLocator.role("button", { name: "Usage may be out of date" });

for (const [state, report, kept, warnings] of [
  ["figures", usageCosting({ "claude-opus-5-6": { "2026-09-01": 12.5 } }), "$12.50", 1],
  ["heading while sessions are counted", { ...usageCosting({}), uncounted: 1 }, "Usage", 0],
  ["heading with nothing used", usageCosting({}), "Usage", 0],
] as const) {
  test(
    `a failed refresh says so and shows the ${state}`,
    testEffect(() =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
        const { layer, usage, interrupt } = yield* testSessionHub;
        yield* Ref.set(usage, report);

        const { play } = yield* openSummary(layer);

        yield* TestHost.settle;
        assert.equal(play.root.query(Locator.text(unavailable)), undefined);
        assert.equal(play.root.query(outdated), undefined);

        yield* interrupt;
        yield* TestClock.adjust("5 minutes");
        yield* TestHost.settle;
        assert(play.root.query(Locator.and(HtmlLocator.role("status"), Locator.text(unavailable))));
        assert.equal(
          play.root.query(Locator.text("Usage for 1 session may be incomplete.")),
          undefined,
        );
        assert.equal(play.root.all(outdated).length, warnings);
        assert(play.root.all(Locator.text(kept, { exact: true })).length > 0);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
