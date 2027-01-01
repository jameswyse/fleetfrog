import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

const heights = (mark: HTMLElement) =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const report = () => Queue.offerUnsafe(queue, mark.getBoundingClientRect().height);
        const observer = new ResizeObserver(report);

        report();
        observer.observe(mark);

        return observer;
      }),
      (observer) => Effect.sync(() => observer.disconnect()),
    ),
  ).pipe(Stream.changes);

export const watchHeight = Mount.makeStream("WatchHeight", {}, heights);

export const watchShown = Mount.makeStream(
  "WatchShown",
  { args: { mark: Schema.String } },
  (mark: HTMLElement) =>
    heights(mark).pipe(
      Stream.map((height) => height > 0),
      Stream.changes,
    ),
);
