import { Effect } from "effect";
import { Mount } from "effect/ui";

export const tallestReading = 480;

export const measureHeight = Mount.make("MeasureHeight", {}, (content: HTMLElement) =>
  Effect.sync(() => {
    const hasPictures = content.querySelector("img") !== null;

    return hasPictures ? tallestReading : Math.ceil(content.getBoundingClientRect().height);
  }),
);
