import { Array as Arr, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown, Terminal } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";

import { editCounts } from "../diff/editedLines.ts";
import { comparedDocument } from "../library/compare/comparedDocument.ts";
import { comparedLines } from "../library/compare/comparedLines.ts";
import { mainFileOf } from "./listedSkills.ts";
import {
  CompareSkillFile,
  isMarkdown,
  largestShownFile,
  refreshSkillFiles,
} from "./readSkillFile.ts";
import { showInvisibleInPath } from "./showInvisible.ts";
import { changeKind, changeLabels, FileChange, hasNewContents, runs } from "./skillChanges.ts";
import { card, textLink } from "./skillLabels.ts";

import type { View } from "effect/ui";

import type { ItemChange } from "./skillChanges.ts";

const linesAtOnce = 1_000;

const Message = UiSchema.TaggedEnum({ Toggled: {}, ShowedMore: {}, Retried: {} });

const chip = "rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ";

const kindChips = {
  added: chip + "bg-inserted/15 text-ink",
  removed: chip + "bg-deleted/15 text-ink",
  edited: chip + "bg-fill text-ink-muted",
};

export const formattedNote = <M>(h: Html.H<M>) =>
  h.p
    .key("formatted-note")
    .class("text-sm text-ink-muted")
    .children(
      "Formatted leaves out comments and invisible characters. Text shows everything agents read.",
    );

function sizes({ before, after }: FileChange) {
  if (before && after && before.size !== after.size) {
    return `${formatBytes(before.size)} → ${formatBytes(after.size)}`;
  }

  return formatBytes((after ?? before)?.size ?? 0);
}

function runChange({ before, after }: FileChange) {
  if (!before || !after || before.executable === after.executable) {
    return null;
  }

  return after.executable ? "Now executable" : "No longer executable";
}

export const ChangedSkillFile = Html.component({
  name: "ChangedSkillFile",
  props: Schema.Struct({
    owner: Schema.String,
    change: FileChange,
    isFormatted: Schema.Boolean,
    startsOpen: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean, most: Schema.Int }),
  message: Message,
  queries: {
    compared: {
      query: CompareSkillFile,
      args: ({ props: { owner, change, isFormatted }, model }) =>
        model.open && hasNewContents(change)
          ? {
              owner,
              before: change.before,
              after: change.after,
              formatted: isFormatted && isMarkdown(change.path),
            }
          : undefined,
    },
  },
})
  .make({
    init: ({ props }) => ({ open: props.startsOpen, most: linesAtOnce }),
    update: {
      Toggled: ($) => $.evolve({ open: (open) => !open }),
      ShowedMore: ($) => $.evolve({ most: (most) => most + linesAtOnce }),
      Retried: ($) => $.run(refreshSkillFiles.make({})),
    },
    view: (h, { open, most }) => {
      const { change } = h.props;
      const { path, before, after } = change;
      const { compared } = h.queries;
      const found = AsyncResult.isSuccess(compared) ? compared.value : null;
      const lines = found?._tag === "Lines" ? found.lines : null;
      const note = (text: string) => h.p.class("px-4 py-3 text-ink-muted").children(text);

      const body = () => {
        if (!hasNewContents(change)) {
          return note("The contents are the same.");
        }

        if (AsyncResult.isFailure(compared)) {
          return h.div
            .class("flex flex-col items-center gap-3 px-4 py-6 text-center")
            .children(
              h.p
                .attr("role", "alert")
                .children("Couldn’t compare this file. Check your connection and try again."),
              Button(h, { disabled: compared.waiting, onPress: Message.Retried() }).children(
                "Try again",
              ),
            );
        }

        if (found === null) {
          return h.div.key("loading").class("min-h-40").children(PanelLoading(h, "Comparing…"));
        }

        switch (found._tag) {
          case "NotText":
            return note("This file isn’t text, so its contents aren’t shown.");
          case "TooLarge":
            return note(
              `This file is over ${formatBytes(largestShownFile)}, so its contents aren’t shown.`,
            );
          case "Documents":
            return found.compared.isSame
              ? note(
                  "These versions look the same when formatted. Switch to Text to see the change.",
                )
              : h.div
                  .key("document")
                  .class(
                    "mx-auto max-w-3xl px-5 py-6 text-[0.9375rem] leading-relaxed max-xs:px-3 sm:px-8",
                  )
                  .children(comparedDocument(h, found, { before: path, after: path }));

          case "Lines": {
            const shown = found.lines.slice(0, most);

            if (found.lines.length === 0) {
              return note(
                before === null || after === null
                  ? "This file is empty."
                  : "Only its line endings changed.",
              );
            }

            return [
              found.earlier !== "Shown" &&
                h.p
                  .key("earlier")
                  .class("border-b border-line px-4 py-3 text-ink-muted")
                  .children(
                    found.earlier === "NotText"
                      ? "The file this replaces isn’t text, so only the new contents are shown."
                      : `The file this replaces is over ${formatBytes(largestShownFile)}, so only the new contents are shown.`,
                  ),
              ...Arr.chunksOf(shown, linesAtOnce).map((batch, index) =>
                h.pre
                  .key(`lines:${index}`)
                  .attrs({ dir: "auto", tabindex: "-1" })
                  .class(
                    "font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap first:pt-1 last:pb-1",
                  )
                  .children(comparedLines(h, batch)),
              ),
              shown.length < found.lines.length &&
                h.div
                  .key("more")
                  .onMount(focusNewRows({ rows: ":scope > pre" }))
                  .class("border-t border-line px-4 py-2 text-center")
                  .children(
                    Button(h, { tone: "quiet", onPress: Message.ShowedMore() }).children(
                      `Show ${plural(Math.min(found.lines.length - shown.length, linesAtOnce), "more line")}`,
                    ),
                  ),
            ];
          }

          default: {
            const _exhaustive: never = found;

            return _exhaustive;
          }
        }
      };

      const permission = runChange(change);

      return h.section
        .attr("aria-label", showInvisibleInPath(path))
        .class("border-t border-line first:border-t-0")
        .children(
          h.div
            .class("flex min-h-10.5 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-1")
            .children(
              h.h3.class("min-w-40 flex-1 font-medium").children(
                h.button
                  .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
                  .on("click", Message.Toggled())
                  .class("flex min-h-9 w-full min-w-0 items-center gap-2.5 text-start")
                  .children(
                    Icon(
                      h,
                      ChevronDown,
                      "size-4 shrink-0 " + (open ? "" : "-rotate-90 rtl:rotate-90"),
                    ),
                    h.span
                      .attr("dir", "ltr")
                      .class("min-w-0 wrap-anywhere")
                      .children(showInvisibleInPath(path)),
                  ),
              ),
              before === null && h.span.class(kindChips.added).children("New"),
              after === null && h.span.class(kindChips.removed).children("Removed"),
              runs(change) &&
                h.span
                  .class(chip + "inline-flex items-center gap-1 bg-warning/15 text-warning-text")
                  .children(Icon(h, Terminal, "size-3"), permission ?? "Executable"),
              !runs(change) &&
                permission !== null &&
                h.span.class(kindChips.edited).children(permission),
              h.span.class("text-xs text-ink-muted tabular-nums").children(sizes(change)),
              lines && editCounts(h, lines),
            ),
          open && h.div.class("border-t border-line bg-surface").children(body()),
        );
    },
  })
  .pipe(Component.provide(CompareSkillFile.layer));

export const editedByNote = <M>(
  h: Html.H<M>,
  { editedBy, removed }: { readonly editedBy: string | null; readonly removed: boolean },
) =>
  editedBy !== null &&
  h.span
    .class("text-xs text-ink-muted")
    .children(removed ? "Removed by " : "Edited by ", h.bdi.children(editedBy));

export function changedSkill<M>(
  h: Html.H<M>,
  options: {
    readonly owner: string;
    readonly change: ItemChange;
    readonly isFormatted: boolean;
    readonly version?: number;
    readonly opensNewTab?: boolean;
    readonly opensEveryFile?: boolean;
    readonly lead?: View.Children<M, never>[number];
    readonly actions?: View.Children<M, never>[number];
  },
) {
  const { change, owner, isFormatted, version } = options;
  const { name, before, after, files } = change;
  const kind = changeKind(change);
  const main = mainFileOf(name);

  const sourceChanged =
    JSON.stringify(before?.source ?? null) !== JSON.stringify(after?.source ?? null);

  return card(h)
    .key(`skill:${name}`)
    .attr("aria-label", name)
    .children(
      h.div
        .class(
          "section-heading flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-1",
        )
        .children(
          options.lead,
          h.h2.class("min-w-0 flex-1 font-semibold").children(
            after === null
              ? h.span.attr("dir", "ltr").children(name)
              : h.a
                  .attrs({
                    href: AppRoute.Skill.href({
                      params: { name },
                      search: version === undefined ? {} : { version },
                    }),
                    dir: "ltr",
                    target: options.opensNewTab ? "_blank" : undefined,
                  })
                  .class(textLink, "text-ink")
                  .children(name),
          ),
          h.span.class(kindChips[kind]).children(changeLabels[kind]),
          h.span
            .class("text-xs text-ink-muted tabular-nums")
            .children(plural(files.length, "file")),
          options.actions,
        ),
      files.length === 0 &&
        h.p
          .class("px-4 py-3 text-ink-muted")
          .children(sourceChanged ? "Only its source changed." : "Only its description changed."),
      files.map((file) =>
        ChangedSkillFile(h, {
          key: `${name}:${file.path}:${file.before?.checksum}:${file.after?.checksum}:${isFormatted}`,
          props: {
            owner,
            change: file,
            isFormatted,
            startsOpen:
              options.opensEveryFile === true ||
              kind === "edited" ||
              file.path === main ||
              runs(file),
          },
        }),
      ),
    );
}
