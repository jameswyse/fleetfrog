import { Mount } from "effect/ui";

import { Select } from "#/ui/Select.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewChoice } from "./overviewSections.ts";

export const addButtonClass =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-3 text-sm font-medium whitespace-nowrap text-accent-ink hover:bg-accent-hover disabled:opacity-60 max-md:min-h-11 max-md:min-w-11 max-md:px-2.5";

function groupPicker<M, Selection extends string>(
  h: Html.H<M>,
  options: {
    label: string;
    choices: ReadonlyArray<OverviewChoice<Selection>>;
    selection: Selection | null;
    folded: boolean;
    onChoose: (selection: Selection | null) => M;
  },
): View.Children<M, never> {
  const { label, choices, selection, onChoose } = options;
  const folded = options.folded && choices.length > 0;
  const key = (value: Selection | null) => value ?? "all";

  return [
    h.div
      .key("measured")
      .attrs({ inert: folded ? "" : undefined })
      .class(folded ? "invisible absolute inset-0 overflow-hidden" : "flex")
      .children(
        h.div
          .attr("data-measure", "")
          .class("flex w-max items-center gap-0.5")
          .children(
            choices.length > 0 &&
              h.div
                .attrs({ role: "group", "aria-label": label })
                .class("flex gap-0.5")
                .children(
                  choices.map((choice) =>
                    h.button
                      .key(key(choice.selection))
                      .attrs({
                        type: "button",
                        "aria-pressed": choice.selection === selection ? "true" : "false",
                      })
                      .on("click", onChoose(choice.selection))
                      .class(
                        "inline-flex min-h-9 items-center gap-2 rounded-md border border-transparent px-3 text-sm font-medium whitespace-nowrap hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text",
                      )
                      .children(
                        choice.label,
                        choice.count !== null &&
                          h.span
                            .class("font-normal tabular-nums")
                            .children(choice.count.toLocaleString()),
                      ),
                  ),
                ),
          ),
      ),
    folded &&
      h.div
        .key("folded")
        .class("flex gap-1")
        .children(
          Select(h, {
            tone: "soft",
            className: "min-w-0 flex-1 md:max-w-64",
            element: h.select
              .attr("aria-label", label)
              .value(key(selection))
              .on("change", ({ value }) =>
                onChoose(
                  choices.find((choice) => key(choice.selection) === value)?.selection ?? null,
                ),
              ),
            children: choices.map((choice) =>
              h.option
                .key(key(choice.selection))
                .attr("value", key(choice.selection))
                .children(choice.label),
            ),
          }),
        ),
  ];
}

export function OverviewToolbar<M, Selection extends string, R = never>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly choices: ReadonlyArray<OverviewChoice<Selection>>;
    readonly selection: Selection | null;
    readonly folded: boolean;
    readonly onFold: (folded: boolean) => M;
    readonly onChoose: (selection: Selection | null) => M;
    readonly actions?: View.Content<M, R>;
    readonly add: View.Content<M>;
  },
) {
  const { actions, onFold, add } = options;
  const ownRow = actions === undefined ? "min-w-27" : "min-w-27 max-sm:basis-full";

  return h.div.class("flex flex-wrap items-center gap-2").children(
    h.div
      .key("groups")
      .class("relative flex-1", ownRow)
      .onMount(watchOverflow().pipe(Mount.map(onFold)))
      .children(groupPicker(h, options)),
    actions,
    add,
  );
}
