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
            let match = -1;
            let found: Element | undefined;

            for (const mark of marks) {
              match += mark.hasAttribute("data-continued") ? 0 : 1;

              const isCurrent = wanted && match === current;
              mark.toggleAttribute("data-current", isCurrent);
              found ??= isCurrent ? mark : undefined;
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
