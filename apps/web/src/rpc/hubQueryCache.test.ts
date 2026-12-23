import { Effect, Layer, Queue, Ref, Schema, Stream, SubscriptionRef } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { Hub, type HubState } from "./Hub.ts";
import { hubQueryCache } from "./hubQueryCache.ts";

class ReadPage extends Query.Service<ReadPage>()("test/ReadPage", {
  success: Schema.String,
  error: Schema.String,
  staleTime: "Infinity",
}) {}

test(
  "a page opened while the hub is down loads as soon as the hub returns",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<HubState>({
        status: "Restarting",
        snapshot: null,
      });

      const answer = yield* Ref.make<Effect.Effect<string, string>>(Effect.fail("unreachable"));

      const services = Layer.merge(
        ReadPage.toLayer(() => Effect.flatten(Ref.get(answer))),
        hubQueryCache.pipe(
          Layer.provide(Layer.mock(Hub, { fleet: SubscriptionRef.changes(state) })),
        ),
      );

      yield* Effect.gen(function* () {
        const shown = yield* Queue.unbounded<string>();

        yield* ReadPage.changes({}).pipe(
          Stream.filter((result) => !result.waiting && !AsyncResult.isInitial(result)),
          Stream.runForEach(({ _tag }) => Queue.offer(shown, _tag)),
          Effect.forkScoped,
        );

        assert.equal(yield* Queue.take(shown), "Failure");
        yield* Ref.set(answer, Effect.succeed("page"));
        yield* SubscriptionRef.set(state, { status: "Live", snapshot: null });
        assert.equal(yield* Queue.take(shown), "Success");
      }).pipe(Effect.provide(services));
    }),
  ),
);
