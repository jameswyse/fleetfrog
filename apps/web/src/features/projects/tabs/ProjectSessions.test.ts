import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../../fleet/testFleet.ts";
import { orchard, pumpSession, testSessionHub } from "../../sessions/testSessions.ts";
import { ProjectSessions } from "./ProjectSessions.ts";

const project = ProjectId.make(orchard);
const empty = Locator.text("No sessions yet. Start one in a linked repository or folder.");

const open = Effect.fnUntraced(function* (hub: Effect.Success<typeof testSessionHub>) {
  const preferences = yield* testPreferences;

  const play = yield* HtmlPlay.make(ProjectSessions, { owner: "tester", project }).pipe(
    Effect.provide(yield* Layer.build(Layer.merge(hub.layer, preferences.layer))),
  );

  yield* TestHost.settle;

  return play;
});

test(
  "a project's Sessions tab reads only that project and links to the same list in Sessions",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      const play = yield* open(hub);
      const read = hub.requests.find(({ tag }) => tag === "Sessions");
      assert.match(read?.payload, { projects: [project] });
      const addresses = play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href);
      assert(addresses.includes(AppRoute.Sessions.href({ search: { projects: [project] } })));
      assert(addresses.includes(AppRoute.Session.href({ params: { session: pumpSession } })));
      assert.equal(play.root.query(empty), undefined);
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
        const play = yield* open(hub);
        const session = HtmlLocator.role("link", { name: /Which pump/u });
        assert(play.root.query(session));
        yield* hub[change];
        yield* TestClock.adjust("2 minutes");
        yield* TestHost.settle;
        assert(play.root.query(Locator.text(message)));
        assert.equal(play.root.query(session) !== undefined, kept);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
