import { Effect } from "effect";
import { Mount } from "effect/ui";

export const tallestReading = 480;

export const measureHeight = Mount.make("MeasureHeight", {}, (content: HTMLElement) =>
  Effect.sync(() => Math.ceil(content.getBoundingClientRect().height)),
);
