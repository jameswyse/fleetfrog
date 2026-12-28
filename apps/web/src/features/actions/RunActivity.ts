import { Spinner } from "#/ui/Button.ts";

import { describeActiveRunBriefly } from "./actionCopy.ts";
import { progressFraction } from "./runProgress.ts";

import type { Html } from "effect/ui/html";

import type { ActionRun } from "@fleetfrog/protocol/domain/activity";

export const progressClasses =
  "block h-1 appearance-none overflow-hidden rounded-full border-0 bg-sync-soft p-0 [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-sync [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-sync-soft [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-sync motion-safe:[&::-moz-progress-bar]:transition-[width] motion-safe:[&::-moz-progress-bar]:duration-700 motion-safe:[&::-webkit-progress-value]:transition-[width] motion-safe:[&::-webkit-progress-value]:duration-700";

export function RunActivity<M>(
  h: Html.H<M>,
  {
    run,
    layout,
    align,
  }: {
    readonly run: ActionRun;
    readonly layout: "Stacked" | "Inline";
    readonly align: "Start" | "Center";
  },
) {
  const progress = run.state._tag === "Running" ? run.state.progress : null;
  const fraction = progressFraction(progress);

  return h.span
    .attr("title", progress ?? undefined)
    .class(
      `min-w-0 text-sync ${
        layout === "Inline"
          ? `flex items-center gap-2 ${align === "Center" ? "justify-center" : ""}`
          : "block"
      }`,
    )
    .children(
      h.span
        .class(`flex min-w-0 items-center gap-1.5 ${align === "Center" ? "justify-center" : ""}`)
        .children(Spinner(h), h.span.class("truncate").children(describeActiveRunBriefly(run))),
      fraction !== null &&
        h.progress
          .attr("aria-hidden", "true")
          .class(progressClasses, layout === "Inline" ? "min-w-8 flex-1" : "mt-1.5 w-full")
          .attrs({ value: String(fraction), max: "1" }),
      fraction !== null &&
        h.span.class("sr-only").children(`, ${Math.round(fraction * 100)}% done`),
    );
}
