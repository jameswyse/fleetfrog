import { Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import { FolderCog, FolderPlus } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { Select } from "#/ui/Select.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";

import { revealSearch } from "./revealSearch.ts";

import type { Renderer, View } from "effect/ui";

import type { OverviewChoice } from "./overviewSections.ts";

export const manageGroupsRef = Html.ref("Manage groups", "button");

export const addButtonClass =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-3 text-sm font-medium whitespace-nowrap text-accent-ink hover:bg-accent-hover disabled:opacity-60 max-md:px-2.5";

function manageGroupsButton<M>(
  h: Html.H<M>,
  { hasGroups, onPress }: { hasGroups: boolean; onPress: M },
) {
  return h.button
    .key("manage-groups")
    .ref(manageGroupsRef)
    .attrs({
      type: "button",
      "aria-label": hasGroups ? "Manage groups" : undefined,
      title: hasGroups ? "Manage groups" : undefined,
    })
    .on("click", onPress)
    .class(
      "inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
    )
    .children(
      Icon(h, hasGroups ? FolderCog : FolderPlus),
      !hasGroups && h.span.class("max-md:@min-[23rem]/page:sr-only").children("New group"),
    );
}

function groupPicker<M, Selection extends string>(
  h: Html.H<M>,
  options: {
    label: string;
    choices: ReadonlyArray<OverviewChoice<Selection>>;
    hasGroups: boolean;
    selection: Selection | null;
    folded: boolean;
    onChoose: (selection: Selection | null) => M;
    onManage: M | undefined;
  },
): View.Children<M, never> {
  const { label, choices, hasGroups, selection, onChoose, onManage } = options;
  const folded = options.folded && choices.length > 0;
  const key = (value: Selection | null) => value ?? "all";
  const manage = onManage !== undefined && manageGroupsButton(h, { hasGroups, onPress: onManage });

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
            manage !== false && folded ? h.span.class("w-9 shrink-0") : manage,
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
          manage,
        ),
  ];
}

export function OverviewToolbar<M, Selection extends string, R = never>(
  h: Html.H<M>,
  options: {
    readonly groups: {
      readonly label?: string;
      readonly choices: ReadonlyArray<OverviewChoice<Selection>>;
      readonly saved: boolean;
      readonly shown: boolean;
      readonly selection: Selection | null;
      readonly folded: boolean;
      readonly onFold: (folded: boolean) => M;
      readonly onChoose: (selection: Selection | null) => M;
      readonly onManage?: M;
    };
    readonly lead?: View.Content<M, R>;
    readonly find: {
      readonly inputRef: Renderer.Ref<HTMLInputElement>;
      readonly label: string;
      readonly value: string;
      readonly maxLength?: number;
      readonly shortcut?: boolean;
      readonly onSearch: (search: string) => M;
      readonly onClear: M;
      readonly filterMenu: View.Content<M, R>;
    } | null;
    readonly viewMenu?: View.Content<M, R>;
    readonly actions?: View.Content<M, R>;
    readonly add?: View.Content<M>;
  },
) {
  const { groups, find, actions } = options;
  const { choices, saved, shown, selection, folded, onFold, onChoose, onManage } = groups;
  const crowded = find !== null || actions !== undefined;
  const ownRow = crowded ? "min-w-27 max-sm:basis-full" : "min-w-27";

  return h.div.class("flex flex-wrap items-center gap-2 max-md:gap-1.5").children(
    shown || selection !== null || !saved
      ? h.div
          .key("groups")
          .class(
            "relative flex-1",
            choices.length > 0 ? ownRow : "max-md:flex-none max-md:@max-[23rem]/page:basis-full",
          )
          .onMount(watchOverflow().pipe(Mount.map(onFold)))
          .children(
            groupPicker(h, {
              label: groups.label ?? "Show group",
              choices: shown || selection !== null ? choices : [],
              hasGroups: saved,
              selection,
              folded,
              onChoose,
              onManage,
            }),
          )
      : h.div.key("ungrouped").class("flex-1 max-md:hidden"),
    options.lead,
    find !== null && [
      SearchBox(h, {
        inputRef: find.inputRef,
        label: find.label,
        placeholder: "Search",
        value: find.value,
        maxLength: find.maxLength,
        shortcut: find.shortcut,
        className: "text-sm max-md:min-w-10 max-md:flex-1 max-xs:basis-full md:w-40 xl:w-56",
        onSearch: find.onSearch,
        onClear: find.onClear,
      }).onMount(revealSearch({})),
      find.filterMenu,
    ],
    options.viewMenu,
    actions,
    options.add,
  );
}
