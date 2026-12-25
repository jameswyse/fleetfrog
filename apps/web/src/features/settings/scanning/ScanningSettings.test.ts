import { Effect, Exit, Queue, Layer, Schema, SubscriptionRef } from "effect";
import { HtmlCommand, Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { defaultPollingSettings as polling } from "@fleetfrog/protocol/domain/polling";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live, controlledHub, unconfirmed } from "../../fleet/testFleet.ts";
import { pollingLayer, SavePolling } from "./Polling.ts";
import { IntervalMessage, Intervals, ScanningSettings } from "./ScanningSettings.ts";

test("a status interval in minutes is submitted in seconds", () => {
  const story = Story.start(Intervals, { polling, state: SaveState.Idle() })
    .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value: "1.5" }))
    .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
    .expectExact(SavePolling.make({ name: "idleStatusSeconds", seconds: 90 }));

  assert.deepEqual(story.model.drafts, {});
});
test("Enter blurs the interval and less than five seconds is rejected", () => {
  const field = Locator.attr("id", "watchingStatusSeconds");

  const scene = HtmlScene.start(Intervals, { polling, state: SaveState.Idle() })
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

const Pages = Html.component({
  name: "Pages",
  props: Schema.Struct({ open: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.props.open
      ? ScanningSettings(h, { key: "scanning", props: { route: AppRoute.Scanning() } })
      : h.div(),
});

const dashboard = Effect.gen(function* () {
  const { sent, write, hub, state } = yield* controlledHub;
  const context = yield* Layer.build(pollingLayer.pipe(Layer.provideMerge(hub)));
  const play = yield* HtmlPlay.make(Pages, { open: true }).pipe(Effect.provide(context));

  const edit = Effect.fnUntraced(function* (name: keyof typeof polling, value: string) {
    const field = Locator.attr("id", name);
    yield* play.focus(field);
    yield* play.type(field, value);
    yield* play.blur(field);
  });

  const reply = Effect.fnUntraced(function* (
    exit: Exit.Exit<void, StorageUnavailable> = Exit.void,
  ) {
    assert.equal(yield* Queue.size(sent), 1);
    const request = yield* Queue.take(sent);
    yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
    yield* TestHost.settle;

    return request.payload;
  });

  const report = Effect.fnUntraced(function* (next: typeof polling) {
    yield* SubscriptionRef.set(state, live({ ...fleet, polling: next }));
    yield* TestHost.settle;
  });

  return { play, edit, report, reply, sent, state };
});

test(
  "reopening Scanning keeps earlier writes ahead of the latest edit",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* edit("idleStatusSeconds", "8");
      play.root.setProps({ open: false });
      yield* TestHost.settle;
      play.root.setProps({ open: true });
      yield* TestHost.settle;
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "8");
      yield* edit("idleStatusSeconds", "9");

      for (const idleStatusSeconds of [420, 480, 540]) {
        assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds } });
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a queued write drops an earlier edit superseded by a new report",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, report, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* reply();
      yield* edit("watchingStatusSeconds", "20");
      yield* edit("githubSeconds", "10");
      const reported = { ...polling, idleStatusSeconds: 480, watchingStatusSeconds: 20 };
      yield* report(reported);
      yield* reply();
      assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "8");
      assert.equal(
        play.root.query(Locator.attr("id", "watchingStatusSeconds"))?.props?.value,
        "20",
      );
      assert.equal(play.root.query(Locator.attr("id", "githubSeconds"))?.props?.value, "10");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a queued edit keeps the latest interval from another tab and the earlier local save",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, report, reply } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* edit("watchingStatusSeconds", "20");
      yield* report({ ...polling, githubSeconds: 1800 });
      yield* reply();
      assert.deepEqual(yield* reply(), { patch: { watchingStatusSeconds: 20 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "7");
      assert.equal(
        play.root.query(Locator.attr("id", "watchingStatusSeconds"))?.props?.value,
        "20",
      );
      assert.equal(play.root.query(Locator.attr("id", "githubSeconds"))?.props?.value, "30");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused edit stops the queue and keeps the earlier accepted interval",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply, sent } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* reply();
      yield* edit("watchingStatusSeconds", "20");
      yield* edit("discoverySeconds", "15");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(yield* Queue.size(sent), 0);
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(Locator.text("Saved", { exact: true })), undefined);
      assert.equal(
        play.root.query(Locator.attr("id", "watchingStatusSeconds"))?.props?.value,
        String(polling.watchingStatusSeconds),
      );
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "7");
      yield* edit("githubSeconds", "10");
      assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { edits, reports } of [
  { edits: ["7", "5"], reports: [300, 420] },
  { edits: ["7", "8", "7"], reports: [420, 480] },
] as const) {
  test(
    "a combined report after " +
      edits.join(", ") +
      " minutes allows a later change from another tab",
    testEffect(() =>
      Effect.gen(function* () {
        const { play, edit, reply, report } = yield* dashboard;

        for (const value of edits) {
          yield* edit("idleStatusSeconds", value);
          yield* reply();
        }

        for (const seconds of reports) {
          yield* report({ ...polling, idleStatusSeconds: seconds });
        }

        yield* edit("githubSeconds", "10");
        assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
        assert.equal(
          play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value,
          String(reports[1] / 60),
        );
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "an early report cannot acknowledge a queued reversal",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply, report } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* edit("idleStatusSeconds", "5");
      yield* report(polling);
      yield* reply();
      yield* report({ ...polling, idleStatusSeconds: 420 });
      assert.deepEqual(yield* reply(), { patch: { idleStatusSeconds: 300 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "5");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an earlier report cannot acknowledge a repeated interval still being saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply, report } = yield* dashboard;

      for (const value of ["7", "8"]) {
        yield* edit("idleStatusSeconds", value);
        yield* reply();
      }

      yield* edit("idleStatusSeconds", "7");
      yield* report({ ...polling, idleStatusSeconds: 420 });
      yield* reply();
      yield* report({ ...polling, idleStatusSeconds: 480 });
      yield* edit("githubSeconds", "10");
      assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "7");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a late save reply cannot put an interval superseded by a live report back on screen",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply, report } = yield* dashboard;
      yield* edit("idleStatusSeconds", "7");
      yield* report({ ...polling, idleStatusSeconds: 420 });
      yield* report({ ...polling, idleStatusSeconds: 480 });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "7");
      yield* reply();
      play.root.setProps({ open: false });
      yield* TestHost.settle;
      play.root.setProps({ open: true });
      yield* TestHost.settle;
      yield* edit("githubSeconds", "10");
      assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "8");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the first report after reconnect replaces edits confirmed before the connection dropped",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edit, reply, report, state } = yield* dashboard;

      for (const value of ["7", "8"]) {
        yield* edit("idleStatusSeconds", value);
        yield* reply();
      }

      yield* SubscriptionRef.set(state, { ...live(fleet), status: "Reconnecting" as const });
      yield* TestHost.settle;
      yield* report({ ...polling, idleStatusSeconds: 420 });
      yield* edit("githubSeconds", "10");
      assert.deepEqual(yield* reply(), { patch: { githubSeconds: 600 } });
      assert.equal(play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value, "7");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "reconnecting cannot submit the previous connection's snapshot before the fresh report",
  testEffect(() =>
    Effect.gen(function* () {
      const { edit, play, state, sent } = yield* dashboard;
      yield* SubscriptionRef.set(state, { ...live(fleet), status: "Reconnecting" as const });
      yield* TestHost.settle;
      yield* edit("githubSeconds", "10");
      assert.equal(yield* Queue.size(sent), 0);
      assert(play.root.query(Locator.text("Not saved.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
