import { Effect, Exit, Queue, Layer, SubscriptionRef } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { defaultPollingSettings as polling } from "@fleetfrog/protocol/domain/polling";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live, controlledHub, unconfirmed } from "../../fleet/testFleet.ts";
import { Intervals, ScanningSettings } from "./ScanningSettings.ts";

test("Enter blurs the interval and less than five seconds is rejected", () => {
  const field = Locator.attr("id", "watchingStatusSeconds");

  const scene = HtmlScene.start(Intervals, { polling })
    .type(field, "4")
    .keydown(field, "Enter")
    .resolve(HtmlCommand.Blur, { found: true })
    .blur(field)
    .expectNone();

  assert(scene.query(Locator.attr("aria-invalid", "true")));
  const error = HtmlLocator.role("alert");
  assert.equal(Locator.textOf(scene.get(error)), "Enter an interval of at least 5 seconds.");
  scene.type(field, "3");
  assert(!scene.query(error));
  scene.blur(field);
  assert(scene.query(error));
});

const dashboard = Effect.gen(function* () {
  const { sent, write, hub, state } = yield* controlledHub;

  const play = yield* HtmlPlay.make(ScanningSettings, { route: AppRoute.Scanning() }).pipe(
    Effect.provide(yield* Layer.build(hub)),
  );

  const edit = Effect.fnUntraced(function* (name: keyof typeof polling, value: string) {
    const field = Locator.attr("id", name);
    yield* play.focus(field);
    yield* play.type(field, value);
    yield* play.blur(field);
  });

  const reply = Effect.fnUntraced(function* (
    exit: Exit.Exit<void, StorageUnavailable> = Exit.void,
  ) {
    const request = yield* Queue.take(sent);
    yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
    yield* TestHost.settle;

    return request.payload;
  });

  const report = Effect.fnUntraced(function* (next: typeof polling) {
    yield* SubscriptionRef.set(state, live({ ...fleet, polling: next }));
    yield* TestHost.settle;
  });

  const interval = (name: keyof typeof polling) =>
    play.root.query(Locator.attr("id", name))?.props?.value;

  return { play, edit, interval, report, reply };
});

test(
  "intervals being saved stay on screen when another tab changes a different one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, report, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7.5");
      yield* edit("watchingStatusSeconds", "20");
      yield* report({ ...polling, githubSeconds: 1800 });
      assert.equal(interval("idleStatusSeconds"), "7.5");
      assert.equal(interval("watchingStatusSeconds"), "20");
      assert.equal(interval("githubSeconds"), "30");
      assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds: 450 } });
      assert(play.root.query(Locator.text("Saving…")));
      assert.deepEqual(yield* reply(), { patch: { watchingStatusSeconds: 20 } });
      assert(play.root.query(Locator.text("Saved", { exact: true })));
      assert.equal(interval("watchingStatusSeconds"), "20");
      yield* report({ ...polling, idleStatusSeconds: 480, watchingStatusSeconds: 20 });
      assert.equal(interval("idleStatusSeconds"), "8");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused interval goes back and its error stays while another interval saves",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, reply } = yield* dashboard;
      yield* edit("watchingStatusSeconds", "20");
      yield* edit("discoverySeconds", "15");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(interval("watchingStatusSeconds"), String(polling.watchingStatusSeconds));
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* reply();
      assert.equal(interval("discoverySeconds"), "15");
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* edit("githubSeconds", "10");
      yield* reply();
      assert.equal(play.root.query(Locator.text(unconfirmed)), undefined);
      assert(play.root.query(Locator.text("Saved", { exact: true })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
