import { DateTime, Effect, Exit, Queue } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { defaultPollingSettings as polling } from "@fleetfrog/protocol/domain/polling";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, unconfirmedHub, unconfirmed } from "../../fleet/testFleet.ts";
import { SaveState } from "../useAutoSave.ts";
import { IntervalMessage, Intervals, SavePolling, ScanningSettings } from "./ScanningSettings.ts";

const receivedAt = DateTime.makeUnsafe(0);

test("editing a second interval while saving keeps both changes in seconds", () => {
  const first = { ...polling, idleStatusSeconds: 90 };
  const second = { ...first, watchingStatusSeconds: 5 };

  const story = Story.start(Intervals, { polling, receivedAt })
    .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value: "1.5" }))
    .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
    .expectExact(SavePolling.make({ polling: first, queued: false }))
    .keepPending(SavePolling)
    .send(IntervalMessage.ChangedInterval({ name: "watchingStatusSeconds", value: "5" }))
    .send(IntervalMessage.LeftInterval({ name: "watchingStatusSeconds" }))
    .expectExact(
      SavePolling.make({ polling: first, queued: false }),
      SavePolling.make({ polling: second, queued: true }),
    )
    .resolve(
      SavePolling.make({ polling: first, queued: false }),
      IntervalMessage.FinishedSaving({ state: SaveState.Saved() }),
    )
    .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }));

  assert.equal(story.model.state._tag, "Saved");
});

test("Enter blurs the interval and less than five seconds is rejected", () => {
  const field = Locator.attr("id", "watchingStatusSeconds");

  const scene = HtmlScene.start(Intervals, { polling, receivedAt })
    .type(field, "4")
    .keydown(field, "Enter")
    .resolve(HtmlCommand.Blur, { found: true })
    .blur(field)
    .expectNone();

  assert(scene.query(Locator.attr("aria-invalid", "true")));
  assert(scene.query(Locator.text("at least 5 seconds")));
});

test(
  "a rejected scan interval does not claim to be saved",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ScanningSettings, { route: AppRoute.Scanning() });
      const field = Locator.attr("id", "idleStatusSeconds");
      yield* play.focus(field);
      yield* play.type(field, "7");
      yield* play.blur(field);
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(Locator.text("Saved", { exact: true })), undefined);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test("a refused interval keeps the last accepted edit before the fleet catches up", () => {
  const story = Story.start(Intervals, { polling, receivedAt })
    .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value: "7" }))
    .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
    .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }))
    .send(IntervalMessage.ChangedInterval({ name: "watchingStatusSeconds", value: "20" }))
    .send(IntervalMessage.LeftInterval({ name: "watchingStatusSeconds" }))
    .resolve(
      SavePolling,
      IntervalMessage.FinishedSaving({ state: SaveState.Failed({ message: unconfirmed }) }),
    );

  assert.equal(story.model.state._tag, "Failed");
  story
    .send(IntervalMessage.ChangedInterval({ name: "githubSeconds", value: "10" }))
    .send(IntervalMessage.LeftInterval({ name: "githubSeconds" }))
    .expectExact(
      SavePolling.make({
        polling: { ...polling, idleStatusSeconds: 420, githubSeconds: 600 },
        queued: false,
      }),
    );
});

test(
  "a queued interval cannot resubmit a change after a storage failure",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Intervals, { polling, receivedAt });

        for (const [name, value] of [
          ["idleStatusSeconds", "7"],
          ["watchingStatusSeconds", "20"],
        ] as const) {
          const field = Locator.attr("id", name);
          yield* play.focus(field);
          yield* play.type(field, value);
          yield* play.blur(field);
        }

        const requestId = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId,
          exit: Exit.fail(new StorageUnavailable()),
        });
        yield* TestHost.settle;
        assert(play.root.query(Locator.text(unconfirmed)));
        assert.equal(yield* Queue.size(sent), 0);
        assert.equal(
          play.root.query(Locator.attr("id", "idleStatusSeconds"))?.props?.value,
          String(polling.idleStatusSeconds / 60),
        );
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a report confirming a reverted interval lets a later tab change it", () => {
  const story = Story.start(Intervals, { polling, receivedAt });

  for (const value of ["7", "5"]) {
    story
      .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value }))
      .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
      .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }));
  }

  const external = { ...polling, idleStatusSeconds: 420 };
  story.props({ polling, receivedAt: DateTime.makeUnsafe(1) });
  assert.deepEqual(story.model.submitted, []);
  story
    .props({ polling: external, receivedAt: DateTime.makeUnsafe(2) })
    .send(IntervalMessage.ChangedInterval({ name: "githubSeconds", value: "10" }))
    .send(IntervalMessage.LeftInterval({ name: "githubSeconds" }))
    .expectExact(SavePolling.make({ polling: { ...external, githubSeconds: 600 }, queued: false }));
});

test("a combined report for repeated writes does not hide a later edit from another tab", () => {
  const story = Story.start(Intervals, { polling, receivedAt });

  for (const value of ["7", "8", "7"]) {
    story
      .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value }))
      .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
      .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }));
  }

  for (const seconds of [420, 480]) {
    story.props({
      polling: { ...polling, idleStatusSeconds: seconds },
      receivedAt: DateTime.makeUnsafe(seconds),
    });
  }

  story
    .send(IntervalMessage.ChangedInterval({ name: "githubSeconds", value: "10" }))
    .send(IntervalMessage.LeftInterval({ name: "githubSeconds" }))
    .expectExact(
      SavePolling.make({
        polling: { ...polling, idleStatusSeconds: 480, githubSeconds: 600 },
        queued: false,
      }),
    );
  assert.equal(story.model.submitted.length, 1);
});

test(
  "a report while the first interval is saving cannot acknowledge its queued reversal",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Intervals, { polling, receivedAt });
        const field = Locator.attr("id", "idleStatusSeconds");

        for (const minutes of ["7", "5"]) {
          yield* play.focus(field);
          yield* play.type(field, minutes);
          yield* play.blur(field);
        }

        assert.equal(yield* Queue.size(sent), 1);
        play.root.setProps({ polling, receivedAt: DateTime.makeUnsafe(1) });
        yield* TestHost.settle;
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: yield* Queue.take(sent),
          exit: Exit.void,
        });
        yield* TestHost.settle;
        play.root.setProps({
          polling: { ...polling, idleStatusSeconds: 420 },
          receivedAt: DateTime.makeUnsafe(2),
        });
        yield* TestHost.settle;
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: yield* Queue.take(sent),
          exit: Exit.void,
        });
        yield* TestHost.settle;
        assert.equal(play.root.query(field)?.props?.value, "5");
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("an earlier report cannot acknowledge a repeated interval still being saved", () => {
  const story = Story.start(Intervals, { polling, receivedAt });

  for (const value of ["7", "8"]) {
    story
      .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value }))
      .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
      .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }));
  }

  story
    .send(IntervalMessage.ChangedInterval({ name: "idleStatusSeconds", value: "7" }))
    .send(IntervalMessage.LeftInterval({ name: "idleStatusSeconds" }))
    .keepPending(SavePolling)
    .props({ polling: { ...polling, idleStatusSeconds: 420 }, receivedAt: DateTime.makeUnsafe(1) })
    .resolve(SavePolling, IntervalMessage.FinishedSaving({ state: SaveState.Saved() }))
    .props({ polling: { ...polling, idleStatusSeconds: 480 }, receivedAt: DateTime.makeUnsafe(2) })
    .send(IntervalMessage.ChangedInterval({ name: "githubSeconds", value: "10" }))
    .send(IntervalMessage.LeftInterval({ name: "githubSeconds" }))
    .expectExact(
      SavePolling.make({
        polling: { ...polling, idleStatusSeconds: 420, githubSeconds: 600 },
        queued: false,
      }),
    );
  assert.equal(story.model.saving, 1);
});
