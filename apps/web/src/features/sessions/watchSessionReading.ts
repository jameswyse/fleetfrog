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
          let idle: ReturnType<typeof setTimeout> | undefined;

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
                pressed ||
                dragging ||
                (idle !== undefined && (pointing || overRow(focused))) ||
                Boolean(focused?.closest('[role="menu"],[role="dialog"]')) ||
                (selection !== null &&
                  !selection.isCollapsed &&
                  selection.containsNode(page, true)),
            );
          };

          const activity = (event: Event) => {
            if (overRow(event.target)) {
              clearTimeout(idle);
              idle = setTimeout(() => {
                idle = undefined;
                check();
              }, 5_000);
            }

            check();
          };

          const point = (event: PointerEvent) => {
            pointing = event.pointerType === "mouse" && overRow(event.target);
            activity(event);
          };

          const leave = (event: PointerEvent) => {
            pointing = event.pointerType === "mouse" && overRow(event.relatedTarget);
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
          document.addEventListener("focusin", activity, options);
          document.addEventListener("focusout", () => queueMicrotask(check), options);
          page.addEventListener("keydown", activity, options);
          page.addEventListener("pointermove", point, options);
          page.addEventListener("pointerout", leave, options);
          page.addEventListener("pointerdown", press, options);
          window.addEventListener("pointerup", press, options);
          window.addEventListener("pointercancel", press, options);
          page.addEventListener("dragstart", drag, options);
          window.addEventListener("dragend", drag, options);
          controller.signal.addEventListener("abort", () => clearTimeout(idle));
          check();

          return controller;
        }),
        (controller) => Effect.sync(() => controller.abort()),
      ),
    ).pipe(Stream.changes),
);
