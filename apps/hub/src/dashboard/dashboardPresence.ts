import { Context, Duration, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";

import type { Cause } from "effect";

const beatInterval = Duration.seconds(15);
const longestSilence = Duration.seconds(15);

const countWatchers = Effect.gen(function* () {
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
    watch: Stream.callback<void>(
      (beats) => whileAnswering(beats).pipe(Effect.andThen(Queue.end(beats))),
      { bufferSize: 1 },
    ),
  };
});

export class DashboardPresence extends Context.Service<
  DashboardPresence,
  {
    readonly containers: Effect.Success<typeof countWatchers>;
    readonly watchers: SubscriptionRef.SubscriptionRef<number>;
    readonly watch: Stream.Stream<void>;
  }
>()("fleetfrog/DashboardPresence") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      return { ...(yield* countWatchers), containers: yield* countWatchers };
    }),
  );
}
