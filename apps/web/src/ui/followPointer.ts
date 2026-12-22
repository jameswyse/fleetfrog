import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const followPointer = Mount.makeStream("FollowPointer", { args: {} }, (box: HTMLElement) =>
  Stream.callback<number | null>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = new AbortController();
        const { signal } = listeners;
        const leave = () => Queue.offerUnsafe(queue, null);

        box.addEventListener(
          "pointermove",
          ({ clientX }) => {
            const { left, width } = box.getBoundingClientRect();

            Queue.offerUnsafe(queue, Math.min(1, Math.max(0, (clientX - left) / width)));
          },
          { signal },
        );
        box.addEventListener("pointerleave", leave, { signal });
        box.addEventListener("pointercancel", leave, { signal });

        return listeners;
      }),
      (listeners) => Effect.sync(() => listeners.abort()),
    ),
  ),
);
