import { Effect, Exit, Queue, Layer, Scope, SubscriptionRef } from "effect";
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

  const page = yield* Scope.fork(yield* Effect.scope);

  const open = HtmlPlay.make(ScanningSettings, { route: AppRoute.Scanning() }).pipe(
    Effect.provide(yield* Layer.build(hub)),
  );

  const play = yield* open.pipe(Scope.provide(page));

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

  return { play, edit, interval, report, reply, page, sent, open };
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
  "an interval that isn't a round number of minutes shows two decimals and stays as it was",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, report, sent } = yield* dashboard;
      yield* report({ ...polling, idleStatusSeconds: 70, discoverySeconds: 5 });
      assert.equal(interval("idleStatusSeconds"), "1.17");
      assert.equal(interval("discoverySeconds"), "0.08");

      yield* edit("idleStatusSeconds", "1.17");
      yield* edit("discoverySeconds", "0.08");
      assert.equal(play.root.query(HtmlLocator.role("alert")), undefined);
      assert.equal(yield* Queue.size(sent), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused interval stays ready to retry while other intervals save",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, reply } = yield* dashboard;
      yield* edit("watchingStatusSeconds", "20");
      yield* edit("discoverySeconds", "15");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(interval("watchingStatusSeconds"), "20");
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* reply();
      assert.equal(interval("discoverySeconds"), "15");
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* edit("githubSeconds", "10");
      yield* reply();
      assert(play.root.query(Locator.text(unconfirmed)));
      const field = Locator.attr("id", "watchingStatusSeconds");
      yield* play.focus(field);
      yield* play.blur(field);
      assert.deepEqual(yield* reply(), { patch: { watchingStatusSeconds: 20 } });
      assert.equal(play.root.query(Locator.text(unconfirmed)), undefined);
      assert(play.root.query(Locator.text("Saved", { exact: true })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an equivalent edit while saving stays ready to retry if the save fails",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7.5");
      yield* edit("idleStatusSeconds", "7.50");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(interval("idleStatusSeconds"), "7.50");
      assert(play.root.query(Locator.text(unconfirmed)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an earlier success for the same interval cannot clear a later failed edit",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, interval, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7.5");
      yield* edit("idleStatusSeconds", "8");
      yield* edit("idleStatusSeconds", "7.50");
      yield* reply();
      yield* reply();
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(interval("idleStatusSeconds"), "7.50");
      assert(play.root.query(Locator.text(unconfirmed)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "reopening Scanning keeps interval saves in the order they were submitted",
  testEffect(() =>
    Effect.gen(function* () {
      const { edit, reply, page, sent, open } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7.5");
      yield* edit("idleStatusSeconds", "8");
      yield* Scope.close(page, Exit.void);

      const reopened = yield* open;
      const field = Locator.attr("id", "idleStatusSeconds");
      yield* reopened.focus(field);
      yield* reopened.type(field, "9");
      yield* reopened.blur(field);
      assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds: 450 } });
      assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds: 480 } });
      assert.equal(yield* Queue.size(sent), 1);
      assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds: 540 } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
