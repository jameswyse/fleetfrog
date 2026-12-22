import { Effect, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { RecentSessions } from "./RecentSessions.ts";
import {
  lidSession,
  listed,
  orchard,
  pumpSession,
  snapshot,
  testSessionHub,
} from "./testSessions.ts";

const project = ProjectId.make(orchard);
const props = { owner: "tester", project, machines: snapshot.machines };
const idPrefix = "a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0b0";

const row = (session: typeof SessionId.Type) => AppRoute.Session.href({ params: { session } });

test(
  "a project asks for its own sessions and lists the five that were active last",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, requests, stored } = yield* testSessionHub;
      const active = [1, 2, 3, 4, 5, 6].map((n) => SessionId.make(`${idPrefix}${n}`));

      yield* Ref.set(
        stored,
        active
          .map((session, index) =>
            listed({
              session,
              title: `Session ${index}`,
              project,
              activeAt: `2026-09-0${7 - index}T00:00:00.000Z`,
            }),
          )
          .toReversed(),
      );

      const play = yield* HtmlPlay.make(RecentSessions, props).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* play.expect(HtmlLocator.role("list")).toExist();
      assert.deepEqual(requests[0]?.payload, { projects: [project], subagents: false });

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [
          AppRoute.Sessions.href({ search: { projects: [project] } }),
          ...active.slice(0, 5).map(row),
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
    `a refresh ${reason} says so and leaves ${kept} sessions on the page`,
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
