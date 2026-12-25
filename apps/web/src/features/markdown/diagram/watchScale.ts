import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

export const watchScale = Mount.makeStream(
  "WatchScale",
  { args: { width: Schema.Finite, height: Schema.Finite } },
  (box: HTMLElement, { width, height }) =>
    Stream.callback<number>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new ResizeObserver(([entry]) => {
            if (entry !== undefined) {
              const { contentRect } = entry;

              Queue.offerUnsafe(
                queue,
                Math.min(1, contentRect.width / width, contentRect.height / height),
              );
            }
          });

          observer.observe(box);

          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      ),
    ).pipe(Stream.changes),
);
