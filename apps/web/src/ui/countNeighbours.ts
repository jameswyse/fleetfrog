import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

export const countNeighbours = Mount.make(
  "CountNeighbours",
  { args: { above: Schema.Int, below: Schema.Int } },
  (row: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(({ above, below }) =>
        Effect.sync(() => {
          row.style.setProperty("--rows-above", String(above));
          row.style.setProperty("--rows-below", String(below));
        }),
      ),
      Effect.as(Component.noop),
    ),
);
