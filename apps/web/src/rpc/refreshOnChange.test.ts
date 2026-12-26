import { Deferred, type Duration, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { AsyncResult, Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSessionHub } from "../features/sessions/testSessions.ts";
import { Hub } from "./Hub.ts";
import { makeOwnerClient, OwnerClient } from "./OwnerClient.ts";
import { pushed } from "./pushed.ts";
import { refreshOnChange } from "./refreshOnChange.ts";
import { SessionService } from "./SessionService.ts";
import { testDashboard } from "./testDashboard.ts";

class CountSaves extends Query.Service<CountSaves>()("test/CountSaves", {
  success: Schema.Int,
  ...pushed,
  reactivityKeys: () => ["saves"],
}) {}

const setup = Effect.gen(function* () {
  const { hub, requests, write } = yield* testDashboard;
  const { request } = yield* testSessionHub;
  const fetches = yield* Queue.unbounded<Deferred.Deferred<number>>();
  const told = yield* Queue.unbounded<void>();
  const refreshed = yield* Queue.unbounded<void>();
  const shown = yield* Queue.unbounded<number>();
  const visibility = Query.makeSignal(true);

  const watch: typeof hub.watch = (open) =>
    hub.watch(open).pipe(Stream.tap(() => Queue.offer(told, undefined)));

  const answer = Effect.gen(function* () {
    const reply = yield* Deferred.make<number>();
    yield* Queue.offer(fetches, reply);

    return yield* Deferred.await(reply);
  });

  const client = Layer.effect(
    OwnerClient,
    makeOwnerClient(() =>
      Effect.succeed({
        request,
        save: () => Effect.never,
        arrange: () => Effect.never,
      }),
    ),
  );

  const services = yield* Layer.build(
    Layer.mergeAll(
      CountSaves.toLayer(() =>
        OwnerClient.use((api) => api.request("ada", () => answer)).pipe(Effect.orDie),
      ),
      Query.layer(),
      refreshOnChange,
    ).pipe(
      Layer.provide([
        client,
        Reactivity.layer,
        Layer.mock(SessionService, {
          refresh: () => Queue.offer(refreshed, undefined).pipe(Effect.as({ hubAway: false })),
        }),
        Layer.mock(Hub, { watch }),
        Layer.succeed(Query.Visibility, visibility),
      ]),
    ),
  );

  yield* CountSaves.changes({}).pipe(
    Stream.filter((result) => AsyncResult.isSuccess(result) && !result.waiting),
    Stream.runForEach((result) =>
      AsyncResult.isSuccess(result) ? Queue.offer(shown, result.value) : Effect.void,
    ),
    Effect.provideContext(services),
    Effect.forkScoped,
  );

  const { id } = yield* Queue.take(requests);

  const tell = write({
    _tag: "Chunk",
    clientId: 0,
    requestId: id,
    values: [["saves"]],
  }).pipe(Effect.andThen(Queue.take(told)));

  const nextFetch = (step: Duration.Input) =>
    TestClock.adjust(step).pipe(
      Effect.andThen(Queue.poll(fetches)),
      Effect.repeat({ until: Option.isSome, times: 2 }),
      Effect.flatMap(Effect.fromOption),
    );

  const load = Effect.fnUntraced(function* (value: number) {
    yield* Deferred.succeed(yield* nextFetch("1 second"), value);
    assert.equal(yield* Queue.take(shown), value);
  });

  const layoutChanged = write({
    _tag: "Chunk",
    clientId: 0,
    requestId: id,
    values: [["repositoryLayout"]],
  }).pipe(Effect.andThen(Queue.take(told)));

  return { tell, load, nextFetch, fetches, shown, visibility, refreshed, layoutChanged };
});

test(
  "a page loads again when the hub says its data changed",
  testEffect(() =>
    Effect.gen(function* () {
      const { tell, load } = yield* setup;
      yield* load(1);
      yield* tell;
      yield* load(2);
    }),
  ),
);

test(
  "changes that arrive during a slow load wait for it, then cause one more",
  testEffect(() =>
    Effect.gen(function* () {
      const { tell, load, fetches, shown } = yield* setup;
      const slow = yield* Queue.take(fetches);
      yield* tell;
      yield* tell;
      yield* tell;
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.size(fetches), 0);

      yield* Deferred.succeed(slow, 1);
      assert.equal(yield* Queue.take(shown), 1);
      yield* load(2);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.size(fetches), 0);
    }),
  ),
);

test(
  "a change that waits for a slow load is left until the page is visible again",
  testEffect(() =>
    Effect.gen(function* () {
      const { tell, load, fetches, shown, visibility } = yield* setup;
      const slow = yield* Queue.take(fetches);
      yield* tell;
      visibility.set(false);
      yield* Deferred.succeed(slow, 1);
      assert.equal(yield* Queue.take(shown), 1);
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* Queue.size(fetches), 0);

      visibility.set(true);
      yield* load(2);
    }),
  ),
);

test(
  "coming back before a slow load ends still shows the change",
  testEffect(() =>
    Effect.gen(function* () {
      const { tell, load, fetches, shown, visibility } = yield* setup;
      const slow = yield* Queue.take(fetches);
      yield* tell;
      visibility.set(false);
      yield* TestClock.adjust("1 second");
      visibility.set(true);
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(slow, 1);
      assert.equal(yield* Queue.take(shown), 1);
      yield* load(2);
    }),
  ),
);

for (const { answered, rest } of [
  { answered: "50 millis", rest: "1 second" },
  { answered: "3 seconds", rest: "3 seconds" },
] as const) {
  test(
    `after a refresh that the hub answers in ${answered}, the page rests for ${rest}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { tell, load, nextFetch, fetches, shown } = yield* setup;
        yield* load(1);
        yield* tell;
        const refresh = yield* nextFetch("50 millis");
        yield* TestClock.adjust(answered);
        yield* Deferred.succeed(refresh, 2);
        assert.equal(yield* Queue.take(shown), 2);
        yield* TestClock.adjust("50 millis");

        yield* tell;
        yield* TestClock.adjust(rest);
        assert.equal(yield* Queue.size(fetches), 0);
        yield* Deferred.succeed(yield* nextFetch("50 millis"), 3);
        assert.equal(yield* Queue.take(shown), 3);
      }),
    ),
  );
}

test(
  "a Repos layout notice refreshes the saved layout from the session",
  testEffect(() =>
    Effect.gen(function* () {
      const { load, layoutChanged, refreshed } = yield* setup;
      yield* load(1);
      yield* layoutChanged;
      yield* TestClock.adjust("50 millis");
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Queue.size(refreshed), 1);
    }),
  ),
);
