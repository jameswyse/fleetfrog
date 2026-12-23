import { Component } from "effect/ui";

import { PanelLoading } from "./Loading.ts";

import type { Html } from "effect/ui/html";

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
