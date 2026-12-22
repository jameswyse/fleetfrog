import { Button } from "#/ui/Button.ts";

import { icon } from "./directoryIcons.ts";
import { primary } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

function projectMark<M>(h: Html.H<M>) {
  return h.div
    .attr("aria-hidden", "true")
    .class("relative mx-auto flex h-24 w-48 items-center justify-center text-accent-text")
    .children(
      h.span.class("absolute inset-x-4 border-t-2 border-dashed border-accent/35"),
      h.span
        .class(
          "absolute left-1 -rotate-12 rounded-xl border border-line bg-surface p-3 [&>svg]:size-5",
        )
        .children(icon(h, "branch")),
      h.span
        .class(
          "relative rounded-2xl bg-accent-soft p-4 ring-4 ring-canvas [&>svg]:size-9 [&>svg]:stroke-[1.5]",
        )
        .children(icon(h, "project")),
      h.span
        .class(
          "absolute right-1 rotate-12 rounded-xl border border-line bg-surface p-3 [&>svg]:size-5",
        )
        .children(icon(h, "folder")),
    );
}

export function firstProject<M>(
  h: Html.H<M>,
  {
    blocked,
    onCreate,
    onChooseRepositories,
  }: { blocked: boolean; onCreate: M; onChooseRepositories: M | null },
) {
  return h.div.class("mx-auto max-w-md text-center").children(
    projectMark(h),
    h.h2.class("mt-4 text-2xl font-semibold tracking-tight").children("Create your first project"),
    h.p
      .class("mx-auto mt-2 max-w-sm text-base text-balance text-ink-muted")
      .children("A project brings related repos, services and folders together."),
    h.div.class("mt-6 flex flex-wrap justify-center gap-3").children(
      h.button
        .attr("type", "button")
        .disabled(blocked)
        .class(primary + " min-h-11")
        .on("click", onCreate)
        .children(icon(h, "plus"), "Create project"),
      onChooseRepositories !== null &&
        Button(h, {
          disabled: blocked,
          className: "min-h-11",
          onPress: onChooseRepositories,
        }).children(icon(h, "branch"), "Create from repositories"),
    ),
  );
}
