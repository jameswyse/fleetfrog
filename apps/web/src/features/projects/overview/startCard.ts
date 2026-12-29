import { Button } from "#/ui/Button.ts";

import { Page } from "../directoryModel.ts";
import { draft } from "../referenceDraft.ts";

import type { Html } from "effect/ui/html";

export function startCard<M>(
  h: Html.H<M>,
  options: {
    readonly blocked: boolean;
    readonly onOpen: (page: Page) => M;
  },
) {
  const { blocked, onOpen } = options;

  return h.section
    .attr("aria-labelledby", "overview-start")
    .class("space-y-4 rounded-xl border border-line bg-surface px-5 py-6 sm:px-6")
    .children(
      h.div
        .class("space-y-1")
        .children(
          h.h3
            .attr("id", "overview-start")
            .class("text-lg font-semibold wrap-anywhere")
            .children("Link what this project uses"),
          h.p
            .class("text-ink-muted")
            .children("Link repositories and folders to include their sessions in this project."),
        ),
      h.div.class("flex flex-wrap gap-2.5").children(
        Button(h, {
          tone: "primary",
          disabled: blocked,
          className: "max-md:min-h-11",
          onPress: onOpen(Page.LinkMany()),
        }).children("Link repos"),
        Button(h, {
          disabled: blocked,
          className: "max-md:min-h-11",
          onPress: onOpen(Page.Reference({ value: { ...draft(), kind: "Jira" } })),
        }).children("Add service"),
        Button(h, {
          disabled: blocked,
          className: "max-md:min-h-11",
          onPress: onOpen(Page.Reference({ value: draft() })),
        }).children("Add folder"),
      ),
    );
}
