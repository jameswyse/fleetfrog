import { Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ChangeNotices } from "./changeNotices.ts";

const ada = UserId.make("0b0e4c6e-6f0d-4c39-9d0a-6f8f6b7a1c01");
const ben = UserId.make("0b0e4c6e-6f0d-4c39-9d0a-6f8f6b7a1c02");

const openPage = Effect.fnUntraced(function* (owner: UserId) {
  const { watch } = yield* ChangeNotices;
  const heard = yield* Queue.unbounded<ReadonlyArray<string>>();

  yield* watch(owner).pipe(
    Stream.runForEach((topics) => Queue.offer(heard, topics)),
    Effect.forkScoped({ startImmediately: true }),
  );

  assert.deepEqual(yield* Queue.take(heard), ["repositoryLayout"]);

  return heard;
});

test(
  "a page hears of its owner's changes, and nothing of anyone else's",
  testEffect(() =>
    Effect.gen(function* () {
      const { publish } = yield* ChangeNotices;
      const adasPage = yield* openPage(ada);
      const bensPage = yield* openPage(ben);

      yield* publish(ada, ["saves"]);
      assert.deepEqual(yield* Queue.take(adasPage), ["saves"]);

      yield* TestClock.adjust("1 minute");
      assert.equal(yield* Queue.size(bensPage), 0);
    }).pipe(Effect.provide(ChangeNotices.layer)),
  ),
);

test(
  "a burst of changes reaches a page at once, then as one notice a second",
  testEffect(() =>
    Effect.gen(function* () {
      const { publish } = yield* ChangeNotices;
      const page = yield* openPage(ada);

      yield* publish(ada, ["saves"]);
      assert.deepEqual(yield* Queue.take(page), ["saves"]);

      yield* publish(ada, ["clients"]);
      yield* publish(ada, ["saves"]);
      yield* publish(ada, ["saves"]);
      yield* TestClock.adjust("900 millis");
      assert.equal(yield* Queue.size(page), 0);

      yield* TestClock.adjust("100 millis");
      assert.deepEqual(yield* Queue.take(page), ["clients", "saves"]);

      yield* TestClock.adjust("1 minute");
      assert.equal(yield* Queue.size(page), 0);
    }).pipe(Effect.provide(ChangeNotices.layer)),
  ),
);
