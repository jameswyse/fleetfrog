import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const focusReview = Mount.make("AgentPermissionReview", {}, (panel: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const original = document.activeElement;
      let surroundings: HTMLElement | null = null;

      const reveal = () => {
        if (panel.isConnected && panel.offsetWidth) {
          panel.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      };

      const observer = new ResizeObserver(reveal);
      observer.observe(panel);

      const frame = requestAnimationFrame(() => {
        surroundings = panel.parentElement;
        panel.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        reveal();
      });

      return () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body) {
            return;
          }

          const opener =
            original instanceof HTMLElement && original !== document.body && original.isConnected
              ? original
              : surroundings?.querySelector<HTMLElement>("button");

          opener?.focus({ preventScroll: true });
        });
      };
    }),
    (close) => Effect.sync(close),
  ).pipe(Effect.as(Component.noop)),
);
