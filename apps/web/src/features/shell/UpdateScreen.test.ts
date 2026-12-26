import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ServedDashboard } from "#/rpc/ServedDashboard.ts";
import { IsTyping } from "#/ui/isEditing.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { UpdateScreen } from "./UpdateScreen.ts";

import type { HubState } from "#/rpc/Hub.ts";

const screen = HtmlLocator.role("dialog", { name: "FleetFrog is restarting" });
const showPage = HtmlLocator.role("button", { name: "Show the page" });

const sameVersion = Layer.mock(ServedDashboard, { isReplaced: Effect.succeed(false) });
const typing = (isTyping: () => boolean) => Layer.succeed(IsTyping, isTyping);

const host = Layer.mergeAll(
  TestHost.layer(),
  sameVersion,
  typing(() => false),
);

const connected = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(UpdateScreen, { status: "Live" });

  const becomes = Effect.fnUntraced(function* (status: HubState["status"]) {
    play.root.setProps({ status });
    yield* TestHost.settle;
  });

  return { play, becomes };
});

test(
  "a restart of two seconds never shows the screen",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, becomes } = yield* connected;
      yield* becomes("Restarting");
      yield* TestClock.adjust("2 seconds");
      assert.equal(play.root.query(screen), undefined);
      yield* becomes("Live");
      yield* TestClock.adjust("1 minute");
      assert.equal(play.root.query(screen), undefined);
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "a longer restart shows the screen until the hub is back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, becomes } = yield* connected;
      yield* becomes("Restarting");
      yield* TestClock.adjust("4 seconds");
      yield* play.expect(screen).toHaveText(/this can take a few minutes/u);
      yield* TestClock.adjust("3 minutes");
      yield* play.expect(screen).toHaveText(/check the hub's log/u);
      yield* becomes("Live");
      assert.equal(play.root.query(screen), undefined);
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "a lost connection never shows the screen",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, becomes } = yield* connected;
      yield* becomes("Reconnecting");
      yield* TestClock.adjust("10 minutes");
      assert.equal(play.root.query(screen), undefined);
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "someone who asks for the page keeps it until the next restart",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, becomes } = yield* connected;
      yield* becomes("Restarting");
      yield* TestClock.adjust("4 seconds");
      yield* play.click(showPage);
      yield* TestClock.adjust("10 minutes");
      assert.equal(play.root.query(screen), undefined);

      yield* becomes("Live");
      yield* becomes("Restarting");
      yield* TestClock.adjust("4 seconds");
      yield* play.expect(screen).toExist();
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "the screen waits for someone to stop typing",
  testEffect(() => {
    let isTyping = true;

    return Effect.gen(function* () {
      const { play, becomes } = yield* connected;
      yield* becomes("Restarting");
      yield* TestClock.adjust("20 seconds");
      assert.equal(play.root.query(screen), undefined);
      isTyping = false;
      yield* TestClock.adjust("1 second");
      yield* play.expect(screen).toExist();
    }).pipe(
      Effect.provide(
        Layer.merge(
          host,
          typing(() => isTyping),
        ),
      ),
    );
  }),
);
