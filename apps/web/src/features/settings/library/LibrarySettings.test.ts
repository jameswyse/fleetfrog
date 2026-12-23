import { Effect, Exit, Layer, Queue } from "effect";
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

const openSettings = Effect.gen(function* () {
  const { requests, write, hub } = yield* testDashboard;

  const context = yield* Layer.build(
    Layer.mergeAll(Layer.mock(Hub, hub), Layer.mock(OwnerClient, { request: () => Effect.never })),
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

  const answerUsage = Effect.fnUntraced(function* (limit: number) {
    const { answer } = yield* next("ReadLibraryUsage");
    yield* answer(
      Exit.succeed({
        unavailable: null,
        maximumFileBytes: gigabytes(limit),
        used: gigabytes(40),
        free: gigabytes(900),
      }),
    );
  });

  const field = Locator.attr("id", "largest-file");
  const shown = () => play.root.get(field).props?.value;

  const setLimit = Effect.fnUntraced(function* (value: string) {
    yield* play.focus(field);
    yield* play.type(field, value);
    yield* play.blur(field);
  });

  yield* answerUsage(2);

  return { play, field, shown, setLimit, next, answerUsage };
});

test(
  "a limit being typed stays when an earlier save is confirmed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, field, shown, setLimit, next, answerUsage } = yield* openSettings;
      yield* setLimit("3");
      const first = yield* next("SetLibrarySettings");
      yield* play.focus(field);
      yield* play.type(field, "4");
      yield* first.answer(Exit.void);
      assert.equal(shown(), "4");
      yield* answerUsage(3);
      assert.equal(shown(), "4");

      yield* play.blur(field);
      const second = yield* next("SetLibrarySettings");
      assert.deepEqual(second.payload, { settings: { maximumFileBytes: gigabytes(4) } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the new limit shows from the moment it's saved, and a refused one goes back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, shown, setLimit, next, answerUsage } = yield* openSettings;
      yield* setLimit("5");
      const accepted = yield* next("SetLibrarySettings");
      yield* accepted.answer(Exit.void);
      yield* play.expect(Locator.text("Saved")).toExist();
      assert.equal(shown(), "5");
      yield* answerUsage(5);

      yield* setLimit("6");
      const refused = yield* next("SetLibrarySettings");
      yield* refused.answer(Exit.fail(new StorageUnavailable()));
      yield* answerUsage(5);
      assert.equal(shown(), "5");
      yield* play.expect(Locator.text("didn't confirm")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
