import { Effect } from "effect";

export const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void));

  return Effect.sync(() => cancelAnimationFrame(frame));
});
