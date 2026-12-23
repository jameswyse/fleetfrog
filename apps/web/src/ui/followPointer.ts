import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const followPointer = Mount.makeStream("FollowPointer", { args: {} }, (box: HTMLElement) =>
  Stream.callback<number | null>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = new AbortController();
        const { signal } = listeners;
        const leave = () => Queue.offerUnsafe(queue, null);

        const follow = ({ clientX }: PointerEvent) => {
          const { left, width } = box.getBoundingClientRect();

          Queue.offerUnsafe(queue, Math.min(1, Math.max(0, (clientX - left) / width)));
        };

        box.addEventListener("pointerdown", follow, { signal });
        box.addEventListener("pointermove", follow, { signal });
        box.addEventListener("pointercancel", leave, { signal });
        box.addEventListener(
          "pointerleave",
          ({ pointerType }) => {
            if (pointerType !== "touch") {
              leave();
            }
          },
          { signal },
        );
        document.addEventListener(
          "pointerdown",
          ({ target }) => {
            if (!(target instanceof Node && box.contains(target))) {
              leave();
            }
          },
          { signal },
        );

        return listeners;
      }),
      (listeners) => Effect.sync(() => listeners.abort()),
    ),
  ),
);
