import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export const watchSessionReading = Mount.makeStream(
  "WatchSessionReading",
  {},
  (page: HTMLElement) =>
    Stream.callback<boolean>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const controller = new AbortController();
          const options = { signal: controller.signal, capture: true };
          let pointing = false;
          let pressed = false;
          let dragging = false;

          const overRow = (target: EventTarget | null) =>
            target instanceof Element &&
            page.contains(target) &&
            target.closest("[data-session-rows] li") !== null;

          const check = () => {
            const selection = document.getSelection();
            const focused = document.activeElement;

            Queue.offerUnsafe(
              queue,
              window.scrollY > 0 ||
                pointing ||
                pressed ||
                dragging ||
                overRow(focused) ||
                Boolean(focused?.closest('[role="menu"],[role="dialog"]')) ||
                (selection !== null &&
                  !selection.isCollapsed &&
                  selection.containsNode(page, true)),
            );
          };

          const point = (event: PointerEvent) => {
            const target = event.type === "pointerout" ? event.relatedTarget : event.target;
            pointing = event.pointerType === "mouse" && overRow(target);
            check();
          };

          const press = (event: Event) => {
            pressed = event.type === "pointerdown";
            check();
          };

          const drag = (event: Event) => {
            dragging = event.type === "dragstart";
            check();
          };

          window.addEventListener("scroll", check, options);
          document.addEventListener("selectionchange", check, options);
          document.addEventListener("focusin", check, options);
          document.addEventListener("focusout", () => queueMicrotask(check), options);
          page.addEventListener("pointerover", point, options);
          page.addEventListener("pointerout", point, options);
          page.addEventListener("pointerdown", press, options);
          window.addEventListener("pointerup", press, options);
          window.addEventListener("pointercancel", press, options);
          page.addEventListener("dragstart", drag, options);
          window.addEventListener("dragend", drag, options);
          check();

          return controller;
        }),
        (controller) => Effect.sync(() => controller.abort()),
      ),
    ).pipe(Stream.changes),
);
