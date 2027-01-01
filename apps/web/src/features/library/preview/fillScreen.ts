import { Effect, Queue, Stream } from "effect";
import { Command, Mount } from "effect/ui";

export const previewFrame = "data-preview-frame";

export const leaveFullscreen = Command.make("Library/leaveFullscreen", { args: {} }, () =>
  Effect.promise(async () => {
    if ("document" in globalThis && document.fullscreenElement !== null) {
      await document.exitFullscreen();
    }
  }),
);

export const fillScreen = Mount.makeStream("FillScreen", { args: {} }, (button: HTMLElement) =>
  Stream.callback<boolean>(
    Effect.fnUntraced(function* (queue) {
      const page = button.ownerDocument;
      const frame = button.closest<HTMLElement>(`[${previewFrame}]`);

      if (frame === null) {
        return;
      }

      const report = () =>
        Queue.offerUnsafe(
          queue,
          page.fullscreenElement === frame || frame.matches(":popover-open"),
        );

      const toggleFullscreen = () => {
        const change =
          page.fullscreenElement === null ? frame.requestFullscreen() : page.exitFullscreen();

        change.catch(report);
      };

      const togglePopover = () => {
        if (frame.popover === null) {
          frame.popover = "manual";
          frame.showPopover();
        } else {
          frame.popover = null;
        }

        report();
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const listeners = new AbortController();
          const { signal } = listeners;

          button.addEventListener(
            "click",
            page.fullscreenEnabled ? toggleFullscreen : togglePopover,
            { signal },
          );
          page.addEventListener("fullscreenchange", report, { signal });

          return listeners;
        }),
        (listeners) => Effect.sync(() => listeners.abort()),
      );
    }),
  ),
);
