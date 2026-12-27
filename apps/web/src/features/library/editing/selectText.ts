import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import type { ReadingPosition } from "../preview/readingPosition.ts";

function reveal(field: HTMLTextAreaElement, from: number, to: number) {
  field.setSelectionRange(from, to);
  const measure = field.cloneNode(false);

  if (measure instanceof HTMLTextAreaElement) {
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
    field.setSelectionRange(0, 0);
    field.scrollTop = 0;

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

export const showMatch = Mount.make(
  "Library/showMatch",
  {
    args: {
      step: Schema.NullOr(Schema.Int),
      match: Schema.NullOr(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
    },
  },
  (panes: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ match }) =>
      Effect.sync(() => {
        const field = panes.querySelector("textarea");

        if (field && match) {
          reveal(field, match.from, match.to);
        }
      }),
    ).pipe(Effect.as(Component.noop)),
);
