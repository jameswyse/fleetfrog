import { Effect, Exit, Layer, Queue } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LibrarySettings } from "./LibrarySettings.ts";

import type { LibraryUsage } from "@fleetfrog/protocol/library/libraryItem";

const gigabytes = (count: number) => count * 1_000_000_000;

const openSettings = Effect.fnUntraced(function* (
  missing: Effect.Effect<never, StorageUnavailable> = Effect.never,
) {
  const { requests, write, hub } = yield* testDashboard;

  const context = yield* Layer.build(
    Layer.mergeAll(
      Reactivity.layer,
      Layer.mock(Hub, hub),
      Layer.mock(OwnerClient, { request: () => missing }),
    ),
  );

  const play = yield* HtmlPlay.make(LibrarySettings, { owner: "tester" }).pipe(
    Effect.provide(context),
  );

  const next = Effect.fnUntraced(function* (tag: string) {
    yield* TestHost.settle;
    const request = yield* Queue.take(requests);
    assert.equal<string>(request.tag, tag);

    return {
      payload: request.payload,
      answer: (exit: Exit.Exit<void | typeof LibraryUsage.Type, StorageUnavailable>) =>
        write({ _tag: "Exit", clientId: 0, requestId: request.id, exit }).pipe(
          Effect.andThen(TestHost.settle),
        ),
    };
  });

  const field = Locator.attr("id", "maximum-upload-size");
  const shown = () => play.root.get(field).props?.value;
  const locked = () => play.root.get(field).attrs?.disabled === "";

  const setLimit = Effect.fnUntraced(function* (value: string) {
    yield* play.focus(field);
    yield* play.type(field, value);
    yield* play.blur(field);
  });

  const { answer } = yield* next("ReadLibraryUsage");
  yield* answer(
    Exit.succeed({
      unavailable: null,
      maximumFileBytes: gigabytes(2),
      used: gigabytes(40),
      free: gigabytes(900),
    }),
  );

  return { play, shown, locked, setLimit, next };
});

test(
  "the size can't change again until its save is answered, and a refused size goes back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, shown, locked, setLimit, next } = yield* openSettings();
      yield* setLimit("6");
      const { answer } = yield* next("SetLibrarySettings");
      assert.equal(locked(), true);
      assert.equal(shown(), "6");

      yield* answer(Exit.fail(new StorageUnavailable()));
      assert.equal(locked(), false);
      assert.equal(shown(), "2");
      yield* play.expect(Locator.text("didn't confirm")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a saved size stays when the next read fails, and can still go back to the old one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, shown, setLimit, next } = yield* openSettings();
      yield* setLimit("5");
      const { answer } = yield* next("SetLibrarySettings");
      yield* answer(Exit.void);
      yield* play.expect(Locator.text("Saved")).toExist();
      assert.equal(shown(), "5");

      yield* TestClock.adjust("30 seconds");
      const reading = yield* next("ReadLibraryUsage");
      yield* reading.answer(Exit.fail(new StorageUnavailable()));
      assert.equal(shown(), "5");

      yield* setLimit("2");
      const { payload } = yield* next("SetLibrarySettings");
      assert.deepEqual(payload, { settings: { maximumFileBytes: gigabytes(2) } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed check for missing files says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSettings(Effect.fail(new StorageUnavailable()));
      yield* play.expect(Locator.text("Couldn’t check for missing files")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
