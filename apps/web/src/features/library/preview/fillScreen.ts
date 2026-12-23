import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const previewFrame = "data-preview-frame";

export interface ScreenState {
  readonly supported: boolean;
  readonly filled: boolean;
}

export const fillScreen = Mount.makeStream("FillScreen", { args: {} }, (button: HTMLElement) =>
  Stream.callback<ScreenState>(
    Effect.fnUntraced(function* (queue) {
      const page = button.ownerDocument;
      const frame = button.closest(`[${previewFrame}]`);

      const report = () =>
        Queue.offerUnsafe(queue, {
          supported: page.fullscreenEnabled,
          filled: page.fullscreenElement !== null && page.fullscreenElement === frame,
        });

      const toggle = () => {
        const change =
          page.fullscreenElement === null ? frame?.requestFullscreen() : page.exitFullscreen();

        change?.catch(report);
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          button.addEventListener("click", toggle);
          page.addEventListener("fullscreenchange", report);
          report();
        }),
        () =>
          Effect.sync(() => {
            button.removeEventListener("click", toggle);
            page.removeEventListener("fullscreenchange", report);
          }),
      );
    }),
  ),
);
