import { Effect } from "effect";
import { Mount } from "effect/ui";

export const measureHeight = Mount.make("MeasureHeight", {}, (content: HTMLElement) =>
  Effect.sync(() => {
    const imagesStillToLoad = content.querySelector("img") !== null;

    return imagesStillToLoad ? null : Math.ceil(content.getBoundingClientRect().height);
  }),
);
