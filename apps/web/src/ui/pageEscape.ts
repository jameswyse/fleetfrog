import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const escapeRegion = "data-escape-region";

export function pageEscape<M>(
  name: string,
  message: M,
  takesUnfocused: (region: HTMLElement) => boolean,
) {
  return Mount.makeStream(name, { args: {} }, (region: HTMLElement) =>
    Stream.callback<M>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (event: KeyboardEvent) => {
            if (
              event.key !== "Escape" ||
              event.defaultPrevented ||
              event.isComposing ||
              // oxlint-disable-next-line typescript/no-deprecated -- Safari can end composition with 229 after isComposing clears.
              event.keyCode === 229 ||
              !(event.target instanceof Element)
            ) {
              return;
            }

            const unfocused = event.target === document.body;
            const innermost = event.target.closest(`[${escapeRegion}]`);

            if (unfocused ? takesUnfocused(region) : innermost === region) {
              event.preventDefault();
              Queue.offerUnsafe(queue, message);
            }
          };

          window.addEventListener("keydown", listener);

          return listener;
        }),
        (listener) => Effect.sync(() => window.removeEventListener("keydown", listener)),
      ),
    ),
  );
}
