import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { Count } from "@fleetfrog/protocol/domain/count";

import { SearchText } from "./sessionQueries.ts";

const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void));

  return Effect.sync(() => cancelAnimationFrame(frame));
});

function openAround(found: Element) {
  let closed = found.closest("details:not([open])");

  while (closed !== null) {
    closed.setAttribute("open", "");
    closed = closed.closest("details:not([open])");
  }
}

export const revealMatch = Mount.make(
  "RevealMatch",
  {
    args: { wanted: Schema.Boolean, text: SearchText, current: Schema.NullOr(Count) },
  },
  (body: HTMLElement, _args, changes) => {
    let shown = false;

    return changes.pipe(
      Stream.runForEach(({ wanted, current }) =>
        Effect.andThen(
          nextFrame,
          Effect.sync(() => {
            const marks = Array.from(body.querySelectorAll("mark"));

            const found = wanted && current !== null ? (marks[current] ?? marks.at(-1)) : undefined;

            for (const mark of marks) {
              mark.toggleAttribute("data-current", mark === found);
            }

            const place = found ?? (wanted && !shown ? (marks[0] ?? body) : undefined);
            shown = wanted;

            if (place !== undefined) {
              openAround(place);
              place.scrollIntoView({ block: "nearest" });
            }
          }),
        ),
      ),
      Effect.as(Component.noop),
    );
  },
);
