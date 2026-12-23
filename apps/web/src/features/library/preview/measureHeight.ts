import { Effect } from "effect";
import { Mount } from "effect/ui";

export const tallestReading = 480;

const settled = (image: HTMLImageElement) =>
  Effect.callback<void>((resume) => {
    const settle = () => resume(Effect.void);
    const listening = new AbortController();
    image.addEventListener("load", settle, listening);
    image.addEventListener("error", settle, listening);

    return Effect.sync(() => listening.abort());
  });

export const measureHeight = Mount.make("MeasureHeight", {}, (content: HTMLElement) =>
  Effect.gen(function* () {
    const height = () => Math.ceil(content.getBoundingClientRect().height);

    if (height() < tallestReading) {
      const loading = [...content.querySelectorAll("img")].filter(({ complete }) => !complete);
      yield* Effect.forEach(loading, settled, { concurrency: "unbounded", discard: true });
    }

    return height();
  }),
);
