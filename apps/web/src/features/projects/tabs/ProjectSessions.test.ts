import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../../fleet/testFleet.ts";
import { orchard, pumpSession, testSessionHub } from "../../sessions/testSessions.ts";
import { openProjectTab } from "../testProjectTab.ts";
import { ProjectSessions } from "./ProjectSessions.ts";

const project = ProjectId.make(orchard);
const empty = HtmlLocator.role("heading", { name: "No sessions yet" });

const open = Effect.fnUntraced(function* (hub: Effect.Success<typeof testSessionHub>) {
  const preferences = yield* testPreferences;

  return yield* openProjectTab(
    Layer.merge(hub.layer, preferences.layer),
    { tab: "sessions" },
    (h, route) => ProjectSessions(h, { props: { owner: "tester", route } }),
  );
});

test(
  "a project's Sessions tab reads only that project, and each session opens as part of it",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      const { play } = yield* open(hub);
      const read = hub.requests.find(({ tag }) => tag === "Sessions");
      assert.match(read?.payload, { projects: [project] });
      const addresses = play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href);
      assert(
        addresses.includes(
          AppRoute.Session.href({ params: { session: pumpSession }, search: { project } }),
        ),
      );
      assert.equal(play.root.query(empty), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project's Sessions tab that can't load offers another try",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      yield* hub.interrupt;
      const { play } = yield* open(hub);
      const retry = HtmlLocator.role("button", { name: "Try again" });
      assert(play.root.query(Locator.text("Couldn’t load sessions.")));
      yield* hub.recover;
      yield* play.click(retry);
      yield* play.expect(HtmlLocator.role("link", { name: /Which pump/u })).toExist();
      assert.equal(play.root.query(retry), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying again after the hub refused the projects asks for them again, then shows the sessions",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      yield* hub.refuseProjects;
      const { play } = yield* open(hub);
      assert(play.root.query(Locator.text("The hub refused this request.")));

      yield* hub.recover;
      const { release } = yield* hub.hold("WatchProjects");
      yield* play.click(HtmlLocator.role("button", { name: "Try again" }));
      yield* TestClock.adjust("5 seconds");
      yield* TestHost.settle;
      assert(play.root.query(HtmlLocator.role("button", { name: "Trying again…" })));

      yield* release;
      yield* play.expect(HtmlLocator.role("link", { name: /Which pump/u })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { reason, change, message, kept } of [
  {
    reason: "a session list that can't refresh stays and says it may be out of date",
    change: "interrupt",
    message: "Couldn’t refresh the session list. It may be out of date.",
    kept: true,
  },
  {
    reason: "a session list the hub refuses goes away and says so",
    change: "refuse",
    message: "The hub refused this request.",
    kept: false,
  },
] as const) {
  test(
    reason,
    testEffect(() =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
        const hub = yield* testSessionHub;
        const { play } = yield* open(hub);
        const session = HtmlLocator.role("link", { name: /Which pump/u });
        assert(play.root.query(session));
        yield* hub[change];
        yield* TestClock.adjust("5 minutes");
        yield* TestHost.settle;
        assert(play.root.query(Locator.text(message)));
        assert.equal(play.root.query(session) !== undefined, kept);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
