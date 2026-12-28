import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const keepGridFocusVisible = Mount.make("KeepGridFocusVisible", {}, (table: HTMLElement) =>
  Effect.sync(() => {
    table.addEventListener("focusin", ({ target }) => {
      if (target instanceof HTMLElement && target.matches(":focus-visible")) {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });

    return Component.noop;
  }),
);
