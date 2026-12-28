import { Effect, Exit, Layer, Queue } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { testDashboard, admin } from "#/rpc/testDashboard.ts";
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

  const play = yield* HtmlPlay.make(LibrarySettings, { owner: admin.id, admin: true }).pipe(
    Effect.provide(context),
  );

  const next = Effect.fnUntraced(function* (tag: string) {
    yield* TestHost.settle;
    const request = yield* Queue.take(requests);
    assert.equal<string>(request.tag, tag);

    return {
      payload: request.payload,
      answer: (
        exit: Exit.Exit<
          void | typeof LibraryUsage.Type | { used: number; storageAllowanceBytes: number | null },
          StorageUnavailable
        >,
      ) =>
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

  const storage = yield* next("ReadLibraryStorage");
  yield* storage.answer(
    Exit.succeed({ used: gigabytes(12.5), storageAllowanceBytes: gigabytes(12.6) }),
  );
  yield* play.expect(Locator.text("12.5 GB of 12.6 GB")).toExist();

  return { play, shown, locked, setLimit, next };
});

test(
  "a user sees only their own Library use, with no hub controls",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, write, hub } = yield* testDashboard;

      const context = yield* Layer.build(
        Layer.mergeAll(
          Reactivity.layer,
          Layer.mock(Hub, hub),
          Layer.mock(OwnerClient, {
            request: () => Effect.die("unexpected missing files request"),
          }),
        ),
      );

      const play = yield* HtmlPlay.make(LibrarySettings, { owner: admin.id, admin: false }).pipe(
        Effect.provide(context),
      );

      yield* TestHost.settle;
      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "ReadLibraryStorage");
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ used: gigabytes(3), storageAllowanceBytes: null }),
      });
      yield* play.expect(Locator.text("3 GB · Unlimited")).toExist();
      yield* play.expect(Locator.text("Maximum upload size")).toBeAbsent();
      assert.equal(yield* Queue.size(requests), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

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
      const personal = yield* next("ReadLibraryStorage");
      yield* personal.answer(Exit.succeed({ used: 0, storageAllowanceBytes: null }));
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
