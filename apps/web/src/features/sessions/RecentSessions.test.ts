import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { RecentSessions } from "./RecentSessions.ts";
import { lidSession, orchard, pumpSession, snapshot, testSessionHub } from "./testSessions.ts";

const project = ProjectId.make(orchard);
const props = { owner: "tester", project, snapshot };

test(
  "a project asks for its own sessions and lists the most recently active first",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, requests } = yield* testSessionHub;

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* play.expect(HtmlLocator.role("list")).toExist();
      assert.deepEqual(requests[0]?.payload, { projects: [project], subagents: false });

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [
          AppRoute.Sessions.href({ search: { projects: [project] } }),
          AppRoute.Session.href({ params: { session: lidSession } }),
          AppRoute.Session.href({ params: { session: pumpSession } }),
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
      yield* purge(lidSession);

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;
      assert(play.root.query(Locator.text("No sessions yet.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed refresh says so and keeps the sessions it already showed",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, refuse } = yield* testSessionHub;

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* play.expect(HtmlLocator.role("list")).toExist();
      yield* refuse;
      yield* TestClock.adjust("1 minute");
      yield* TestHost.settle;

      assert(play.root.query(Locator.text("Unable to load the latest sessions.")));
      assert.equal(play.root.all(HtmlLocator.role("listitem")).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
