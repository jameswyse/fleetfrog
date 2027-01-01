import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import { PanelLoading } from "./Loading.ts";

import type { Html } from "effect/ui/html";

export const collapseIconPicker = Mount.make("CollapseIconPicker", {}, (region: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const close = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) {
          return;
        }

        const toggle = region.querySelector<HTMLElement>(
          ':scope[open] > summary, :scope > button[aria-expanded="true"]',
        );

        if (toggle) {
          event.preventDefault();
          toggle.click();
          toggle.focus();
        }
      };

      region.addEventListener("keydown", close);

      return close;
    }),
    (close) => Effect.sync(() => region.removeEventListener("keydown", close)),
  ).pipe(Effect.as(Component.noop)),
);

export const LazyIconPicker = Component.lazy("IconPicker", () =>
  import("./IconPicker.ts").then((module) => module.IconPicker),
);

export function openingIconPicker<M>(h: Html.H<M>, { _tag }: Component.Lazy.Result) {
  return _tag === "Failure"
    ? h.p
        .attr("role", "alert")
        .class("py-6 text-center text-ink-muted")
        .children("Unable to load the icons. Close this and try again.")
    : PanelLoading(h, "Loading icons…", "py-6");
}
