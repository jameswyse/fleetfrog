import { DateTime, Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { controlledHub, fleet, live, takeRequest } from "#/features/fleet/testFleet.ts";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AboutPage } from "./AboutPage.ts";

import type { Installation } from "@fleetfrog/protocol/dashboard/rpcs";
import type { Role } from "@fleetfrog/protocol/domain/user";

const installation: Installation = {
  installedAt: DateTime.makeUnsafe("2026-03-12T02:00:00Z"),
  postgresVersion: "18.1",
  databaseBytes: 42_000_000,
  people: 3,
};

const openAbout = Effect.fnUntraced(function* (access: Role | "Open") {
  const { sent, write, hub, state } = yield* controlledHub;

  const play = yield* HtmlPlay.make(AboutPage, { access }).pipe(
    Effect.provide(yield* Layer.build(Layer.mergeAll(Reactivity.layer, hub))),
  );

  yield* TestHost.settle;

  const answer = Effect.fnUntraced(function* (exit: Exit.Exit<Installation, StorageUnavailable>) {
    const request = yield* takeRequest(sent, "ReadInstallation");
    yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
    yield* TestHost.settle;
  });

  const facts = () => play.root.all(Locator.tag("dt")).map(Locator.textOf);

  return { play, sent, state, answer, facts };
});

test(
  "an admin sees what's installed, and a hub without sign-in has no people to count",
  testEffect(() =>
    Effect.gen(function* () {
      const about = yield* openAbout("admin");
      yield* about.play.expect(Locator.text("Loading…")).toHaveCount(4);
      yield* about.answer(Exit.succeed(installation));
      yield* about.play.expect(Locator.text("Loading…")).toBeAbsent();
      yield* about.play.expect(Locator.text("42 MB")).toExist();
      yield* about.play.expect(Locator.text("18.1")).toExist();
      assert.deepEqual(about.facts(), [
        "Machines",
        "People",
        "First installed",
        "PostgreSQL",
        "Database size",
      ]);

      const open = yield* openAbout("Open");
      yield* open.answer(Exit.succeed({ ...installation, people: null }));
      assert.deepEqual(open.facts(), [
        "Machines",
        "First installed",
        "PostgreSQL",
        "Database size",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a regular user sees the version and machines, and the page never asks for the rest",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, sent, state, facts } = yield* openAbout("user");
      yield* SubscriptionRef.set(state, live({ ...fleet, newerVersion: "1.2.0" }));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Version 1.1.0")).toExist();
      yield* play.expect(Locator.text("FleetFrog 1.2.0 is available")).toBeAbsent();
      assert.deepEqual(facts(), ["Machines"]);
      assert.equal(yield* Queue.size(sent), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an admin sees a newer release with what's new and how to update",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, state } = yield* openAbout("admin");
      yield* play.expect(HtmlLocator.role("link", { name: /^How to update/ })).toBeAbsent();
      yield* SubscriptionRef.set(state, live({ ...fleet, newerVersion: "1.2.0" }));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("FleetFrog 1.2.0 is available")).toExist();
      assert.match(
        String(play.root.get(HtmlLocator.role("link", { name: /^What's new/ })).attrs?.href),
        /1\.2\.0/,
      );
      yield* play.expect(HtmlLocator.role("link", { name: /^How to update/ })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "facts the hub couldn't read are left out until a later try answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer, facts } = yield* openAbout("admin");
      yield* answer(Exit.fail(new StorageUnavailable()));
      yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Couldn’t load the rest/);
      assert.deepEqual(facts(), ["Machines"]);

      yield* TestClock.adjust("1 minute");
      yield* answer(Exit.succeed(installation));
      yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      assert.equal(facts().length, 5);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the frog hops on arrival and a press replays the hop once",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openAbout("user");
      const frog = HtmlLocator.role("button", { name: "Make the frog hop" });
      const hopping = () => play.root.query(Locator.className("hop"));

      assert(play.root.query(Locator.className("hop-on-arrival")));
      yield* play.click(frog);
      const firstHop = hopping();
      assert(firstHop);

      yield* TestClock.adjust("1 second");
      yield* play.click(frog);
      assert.equal(hopping(), firstHop);

      yield* TestClock.adjust("100 millis");
      yield* play.click(frog);
      assert.notEqual(hopping(), firstHop);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
