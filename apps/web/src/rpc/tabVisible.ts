import { Effect, Queue, Stream } from "effect";
import { Query } from "effect/ui";

export const tabVisible = Stream.callback<boolean>(
  Effect.fnUntraced(function* (queue) {
    const visibility = yield* Query.Visibility;

    yield* Effect.acquireRelease(
      Effect.sync(() => visibility.subscribe((visible) => Queue.offerUnsafe(queue, visible))),
      (unsubscribe) => Effect.sync(unsubscribe),
    );

    yield* Queue.offer(queue, visibility.get());
  }),
);
