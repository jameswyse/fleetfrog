import { DateTime, Effect, Layer, Queue } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { CloudSandboxes } from "./CloudSandboxes.ts";

import type { BoatStatus, SandboxReading } from "@fleetfrog/protocol/domain/boat";

const now = DateTime.makeUnsafe("2027-01-02T12:00:00Z");

const greenhouse: SandboxReading = {
  readAt: DateTime.makeUnsafe("2026-12-30T12:00:00Z"),
  awake: [
    {
      id: "bx_23456789",
      name: "greenhouse",
      awakeSince: DateTime.makeUnsafe("2026-12-28T12:00:00Z"),
      dollarsThisMonth: 1.5,
    },
  ],
  monthStart: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
  dollarsThisMonth: 25.2,
};

const failure = "This Boat key has expired. Create a new one.";

const setUp = Effect.gen(function* () {
  yield* TestClock.setTime(now.epochMilliseconds);
  const { hub, requests, write } = yield* testDashboard;

  const play = yield* HtmlPlay.make(CloudSandboxes, {}).pipe(
    Effect.provide(Layer.merge(Layer.mock(Hub, hub), TestHost.layer())),
  );

  const { id: requestId } = yield* Queue.take(requests);

  const answer = (status: BoatStatus | null) =>
    write({ _tag: "Chunk", clientId: 0, requestId, values: [status] });

  const shows = (...expected: ReadonlyArray<string>) =>
    Effect.forEach(expected, (text) => play.expect(Locator.text(text)).toExist());

  const linkTo = (name: string | RegExp) =>
    play.root.get(HtmlLocator.role("link", { name })).attrs?.href;

  return { play, answer, shows, linkTo };
});

test(
  "Fleet shows sandboxes only while Boat is connected",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer, shows, linkTo } = yield* setUp;
      const heading = HtmlLocator.role("heading", { name: "Cloud sandboxes" });
      yield* answer(null);
      yield* play.expect(heading).toBeAbsent();

      yield* answer({ reading: greenhouse, failure: null });

      yield* shows(
        "1 awake",
        "25.20 of machine time in December, at list price",
        "greenhouse",
        "5 days ago",
        "1.50",
      );

      assert.equal(linkTo(/Open Boat/), "https://boat.dev/dashboard?tab=sandboxes");

      yield* answer(null);
      yield* play.expect(heading).toBeAbsent();
    }),
  ),
);

test(
  "with none awake there's no list, only the line that says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer, shows } = yield* setUp;
      yield* answer({ reading: { ...greenhouse, awake: [] }, failure: null });
      yield* shows("None awake");
      assert.equal(play.root.query(HtmlLocator.role("list")), undefined);
    }),
  ),
);

test(
  "an answer Boat hasn't renewed gives its age and leads to the settings",
  testEffect(() =>
    Effect.gen(function* () {
      const { answer, shows, linkTo } = yield* setUp;
      yield* answer({ reading: { ...greenhouse, awake: [] }, failure });
      yield* shows("None awake when last read", "3 days ago");
      assert.equal(linkTo("Check the connection"), "/settings/boat");

      yield* answer({ reading: null, failure });
      yield* shows("The hub couldn't read them from Boat.");
      assert.equal(linkTo("Check the connection"), "/settings/boat");
    }),
  ),
);
