import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const secondaryButton = 2;

function isOnSelectedText({ clientX: x, clientY: y }: MouseEvent) {
  const selection = document.getSelection();

  return (
    selection !== null &&
    !selection.isCollapsed &&
    Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)).some(
      (range) =>
        [...range.getClientRects()].some(
          ({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom,
        ),
    )
  );
}

export const keepTextMenu = Mount.make("KeepTextMenu", {}, (area: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      const options = { capture: true, signal: listening.signal };

      const editing = (event: Event) =>
        event.target instanceof HTMLTextAreaElement && area.contains(event.target);

      let onText = false;

      window.addEventListener(
        "keydown",
        (event) => {
          if (
            (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) &&
            editing(event)
          ) {
            event.stopImmediatePropagation();
          }
        },
        options,
      );

      area.addEventListener(
        "touchstart",
        (event) => {
          if (editing(event)) {
            event.stopPropagation();
          }
        },
        options,
      );

      window.addEventListener(
        "pointerdown",
        (event) => {
          onText =
            (event.button === secondaryButton || event.ctrlKey) &&
            event.composedPath().includes(area) &&
            isOnSelectedText(event);
        },
        options,
      );

      window.addEventListener(
        "contextmenu",
        (event) => {
          if (onText || editing(event)) {
            event.stopImmediatePropagation();
          }
        },
        options,
      );

      return listening;
    }),
    (listening) => Effect.sync(() => listening.abort()),
  ).pipe(Effect.as(Component.noop)),
);
