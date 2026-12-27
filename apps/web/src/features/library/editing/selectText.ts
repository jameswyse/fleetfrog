import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";

import type { ReadingPosition } from "../preview/readingPosition.ts";

export const editorId = "library-text-editor";

function reveal(field: HTMLTextAreaElement, from: number, to: number) {
  field.setSelectionRange(from, to);
  const measure = field.cloneNode(false);

  if (measure instanceof HTMLTextAreaElement) {
    measure.removeAttribute("id");
    measure.tabIndex = -1;
    measure.style.cssText = `position:absolute;visibility:hidden;height:0;width:${field.clientWidth}px;overflow:hidden`;
    measure.value = field.value.slice(0, from) + "x";
    field.after(measure);
    field.scrollTop = measure.scrollHeight - field.clientHeight / 3;
    measure.remove();
  }
}

export function resumeReading(
  field: HTMLTextAreaElement,
  { excerpt, progress }: typeof ReadingPosition.Type,
) {
  if (progress <= 0) {
    return;
  }

  const text = field.value;
  const found = excerpt ? text.indexOf(excerpt) : -1;

  if (found >= 0 && found === text.lastIndexOf(excerpt)) {
    reveal(field, found, found);
  } else {
    const near = Math.round(text.length * progress);
    field.setSelectionRange(near, near);
    field.scrollTop = progress * (field.scrollHeight - field.clientHeight);
  }
}

export const SelectMatch = Command.make(
  "Library/selectMatch",
  { args: { from: Schema.Int, to: Schema.Int } },
  ({ from, to }) =>
    Effect.sync(() => {
      const field = "document" in globalThis && document.getElementById(editorId);

      if (field && field instanceof HTMLTextAreaElement) {
        field.focus({ preventScroll: true });
        reveal(field, from, to);
      }

      return Component.noop;
    }),
);
