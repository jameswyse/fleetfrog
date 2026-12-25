import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const keepActionFocus = Mount.make("KeepActionFocus", {}, (cancel: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const actions = cancel.closest("section");
      const { activeElement } = document;

      if (
        actions?.contains(activeElement) &&
        activeElement?.checkVisibility({ visibilityProperty: true }) === false
      ) {
        cancel.focus();
      }

      return actions;
    }),
    (actions) =>
      Effect.sync(() => {
        if (!cancel.contains(document.activeElement)) {
          return;
        }

        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            actions?.querySelector<HTMLElement>("button:enabled")?.focus();
          }
        });
      }),
  ).pipe(Effect.as(Component.noop)),
);
