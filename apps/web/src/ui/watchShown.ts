import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

export const watchShown = Mount.makeStream(
  "WatchShown",
  { args: { mark: Schema.String } },
  (mark: HTMLElement) =>
    Stream.callback<boolean>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const report = () => Queue.offerUnsafe(queue, mark.getClientRects().length > 0);
          const observer = new ResizeObserver(report);

          report();
          observer.observe(mark);

          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      ),
    ).pipe(Stream.changes),
);
