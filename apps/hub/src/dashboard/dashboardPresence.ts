import { Context, Duration, Effect, Layer, Queue, SubscriptionRef } from "effect";

import type { Cause, Scope } from "effect";

const beatInterval = Duration.seconds(15);
const longestSilence = Duration.seconds(15);

export class DashboardPresence extends Context.Service<
  DashboardPresence,
  {
    readonly watchers: SubscriptionRef.SubscriptionRef<number>;
    readonly watch: Effect.Effect<Queue.Dequeue<void, Cause.Done>, never, Scope.Scope>;
  }
>()("fleetfrog/DashboardPresence") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const watchers = yield* SubscriptionRef.make(0);

      const whileAnswering = (beats: Queue.Queue<void, Cause.Done>) =>
        Effect.acquireUseRelease(
          SubscriptionRef.update(watchers, (count) => count + 1),
          () =>
            Queue.offer(beats, undefined).pipe(
              Effect.timeout(longestSilence),
              Effect.andThen(Effect.sleep(beatInterval)),
              Effect.forever,
              Effect.ignore,
            ),
          () => SubscriptionRef.update(watchers, (count) => count - 1),
        );

      return {
        watchers,
        watch: Effect.gen(function* () {
          const beats = yield* Queue.bounded<void, Cause.Done>(1);

          yield* whileAnswering(beats).pipe(Effect.andThen(Queue.end(beats)), Effect.forkScoped);

          return beats;
        }),
      };
    }),
  );
}
