import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { RecentSessions } from "./RecentSessions.ts";
import { orchard, pumpSession, snapshot, testSessionHub, valveSession } from "./testSessions.ts";

const project = ProjectId.make(orchard);
const props = { owner: "tester", project, machines: snapshot.machines };

test(
  "a project links its own sessions to their pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, requests } = yield* testSessionHub;

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* play.expect(HtmlLocator.role("list")).toExist();
      assert.deepEqual(requests, [{ tag: "RecentSessions", payload: { project } }]);

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [
          AppRoute.Sessions.href({ search: { projects: [project] } }),
          AppRoute.Session.href({ params: { session: pumpSession } }),
          AppRoute.Session.href({ params: { session: valveSession } }),
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without sessions explains how they join it",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, purge } = yield* testSessionHub;
      yield* purge(pumpSession);
      yield* purge(valveSession);

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;
      assert(play.root.query(Locator.text("No sessions yet.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { reason, change, message, kept } of [
  {
    reason: "that fails",
    change: "interrupt",
    message: "Unable to load the latest sessions.",
    kept: 2,
  },
  {
    reason: "the hub refuses",
    change: "refuse",
    message: "The hub refused this request.",
    kept: 0,
  },
] as const) {
  test(
    `a refresh ${reason} says so and leaves ${plural(kept, "session")} on the page`,
    testEffect(() =>
      Effect.gen(function* () {
        const hub = yield* testSessionHub;

        const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
          Effect.provide(yield* Layer.build(hub.layer)),
        );

        yield* play.expect(HtmlLocator.role("list")).toExist();
        yield* hub[change];
        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;

        assert(play.root.query(Locator.text(message)));
        assert.equal(play.root.all(HtmlLocator.role("listitem")).length, kept);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
