import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";
import { openAround } from "#/ui/openAround.ts";
import { Count } from "@fleetfrog/protocol/domain/count";

import { SearchText } from "./sessionQueries.ts";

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
            let found: Element | undefined;

            for (const [position, mark] of marks.entries()) {
              const match = mark.dataset["match"] ?? String(position);
              const isCurrent = wanted && match === String(current);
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
