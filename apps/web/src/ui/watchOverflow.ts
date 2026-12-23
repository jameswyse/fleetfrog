import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const watchOverflow = Mount.makeStream("WatchOverflow", { args: {} }, (box: HTMLElement) =>
  Stream.callback<boolean>(
    Effect.fnUntraced(function* (queue) {
      const content = box.querySelector("[data-measure]");

      if (content === null) {
        return;
      }

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new ResizeObserver(() =>
            Queue.offerUnsafe(queue, content.scrollWidth > box.clientWidth),
          );

          observer.observe(box);
          observer.observe(content);

          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      );
    }),
  ).pipe(Stream.changes),
);
