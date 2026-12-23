import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const revealChosen = Mount.make("RevealChosen", {}, (list: HTMLElement) =>
  Effect.sync(() => {
    const row = list.querySelector<HTMLElement>("[aria-current]");

    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });

    return Component.noop;
  }),
);

export const chosenRow =
  "scroll-mt-48 lg:scroll-mt-20 focus-visible:-outline-offset-2 aria-[current]:bg-accent-soft aria-[current]:shadow-[inset_3px_0_0_var(--accent)]";
