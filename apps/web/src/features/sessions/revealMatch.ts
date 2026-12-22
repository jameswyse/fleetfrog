import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void));

  return Effect.sync(() => cancelAnimationFrame(frame));
});

export const revealMatch = Mount.make(
  "RevealMatch",
  { args: { wanted: Schema.Boolean } },
  (body: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.filter(({ wanted }) => wanted),
      Stream.runForEach(() =>
        Effect.andThen(
          nextFrame,
          Effect.sync(() =>
            (body.querySelector("mark") ?? body).scrollIntoView({ block: "nearest" }),
          ),
        ),
      ),
      Effect.as(Component.noop),
    ),
);
