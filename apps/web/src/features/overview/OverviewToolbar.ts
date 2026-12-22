import { Equal } from "effect";
import { Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  FolderCog,
  FolderPlus,
  ListFilter,
  Settings2,
} from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { Select } from "#/ui/Select.ts";
import { Switch } from "#/ui/TextField.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";

import { memberWords, type MemberKind } from "../groups/groupMembers.ts";

import type { Renderer, View } from "effect/ui";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { GroupChoice, GroupSelection } from "./overviewSections.ts";
import type { OverviewColumn } from "./OverviewTable.ts";

export const manageGroupsRef = Html.ref("Manage groups", "button");

const toolClass = (active: boolean) =>
  "relative inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium max-md:px-2.5 " +
  (active
    ? "border-accent/50 bg-accent-soft text-accent-text"
    : "border-line bg-surface hover:bg-surface-raised");

const checkClass =
  "flex min-h-9 cursor-pointer items-center gap-2.5 rounded px-3 text-sm hover:bg-surface-raised";

const menuDivider = "border-t border-line pt-1 mt-1";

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
      !hasGroups && h.span.class("max-md:sr-only").children("New group"),
    );
}

function groupPicker<M>(
  h: Html.H<M>,
  options: {
    choices: ReadonlyArray<GroupChoice>;
    hasGroups: boolean;
    selection: GroupSelection;
    folded: boolean;
    onChoose: (selection: GroupSelection) => M;
    onManage: M;
  },
): View.Children<M, never> {
  const { choices, hasGroups, selection, onChoose, onManage } = options;
  const folded = options.folded && choices.length > 0;
  const key = (value: GroupSelection) => value ?? "all";
  const manage = manageGroupsButton(h, { hasGroups, onPress: onManage });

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
                .attrs({ role: "group", "aria-label": "Show group" })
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
                        h.span.class("font-normal tabular-nums").children(String(choice.count)),
                      ),
                  ),
                ),
            folded ? h.span.class("w-9 shrink-0") : manage,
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
              .attr("aria-label", "Show group")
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

interface FilterMenuOptions<M, Filter extends string> {
  readonly legend: string;
  readonly filters: ReadonlyArray<{ value: Filter; label: string; count: number }>;
  readonly active: ReadonlyArray<Filter>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => M;
  readonly onChange: (filters: ReadonlyArray<Filter>) => M;
}

function filterMenu<M, Filter extends string>(
  h: Html.H<M>,
  { legend, filters, active, open, onOpenChange, onChange }: FilterMenuOptions<M, Filter>,
) {
  const filtering = active.length > 0;

  return Menu(h, {
    key: "filter",
    label: filtering ? `Filter, ${active.length} active` : "Filter",
    open,
    onOpenChange,
    triggerClass: toolClass(filtering),
    trigger: [
      Icon(h, ListFilter),
      h.span.class("max-md:hidden").children("Filter"),
      filtering &&
        h.span
          .class(
            "grid min-w-4.5 place-items-center rounded-full bg-accent px-1 text-xs leading-4.5 text-accent-ink max-md:absolute max-md:-end-1.5 max-md:-top-1.5",
          )
          .children(String(active.length)),
    ],
    content: [
      h.fieldset.children(
        h.legend.class("px-3 pt-2 pb-1 text-xs text-ink-muted").children(legend),
        filters.map(({ value, label, count }) =>
          h.label
            .key(value)
            .class(checkClass)
            .children(
              h.input
                .attr("type", "checkbox")
                .checked(active.includes(value))
                .on("change", ({ checked }) =>
                  onChange(
                    checked ? [...active, value] : active.filter((other) => other !== value),
                  ),
                )
                .class("size-4 shrink-0 accent-accent"),
              label,
              h.span.class("ms-auto text-ink-muted tabular-nums").children(String(count)),
            ),
        ),
      ),
      filtering &&
        h.div
          .class(menuDivider)
          .children(
            Button(h, { tone: "quiet", className: "w-full", onPress: onChange([]) }).children(
              "Clear filters",
            ),
          ),
    ],
  });
}

interface ViewMenuOptions<M, Column extends string> {
  readonly view: OverviewView<Column>;
  readonly defaultView: OverviewView<Column>;
  readonly columns: ReadonlyArray<OverviewColumn<Column>>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => M;
  readonly onChange: (view: OverviewView<Column>) => M;
}

function viewMenu<M, Column extends string>(
  h: Html.H<M>,
  options: ViewMenuOptions<M, Column> & { readonly hasGroups: boolean },
) {
  const { view, defaultView, columns, hasGroups, onChange } = options;
  const { sort, compact, grouped, hideEmptyGroups, hiddenColumns } = view;
  const sorts = [{ column: "name" as const, label: "Name" }, ...columns];
  const row = "flex min-h-11 items-center justify-between gap-3 px-3";

  return Menu(h, {
    key: "view",
    label: "View options",
    open: options.open,
    onOpenChange: options.onOpenChange,
    triggerClass: toolClass(false),
    trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
    content: [
      h.div.class(row).children(
        h.label.attr("for", "overview-sort").children("Sort by"),
        h.span.class("flex min-w-0 gap-1").children(
          Select(h, {
            tone: "soft",
            className: "w-40 sm:w-36",
            element: h.select
              .attr("id", "overview-sort")
              .value(sort?.by ?? "")
              .on("change", ({ value }) => {
                const by = sorts.find(({ column }) => column === value)?.column;

                return onChange({
                  ...view,
                  sort: by === undefined ? null : { by, descending: by !== "name" },
                });
              }),
            children: [
              defaultView.sort === null && h.option.attr("value", "").children("Default order"),
              ...sorts.map(({ column, label }) =>
                h.option.key(column).attr("value", column).children(label),
              ),
            ],
          }),
          h.button
            .attrs({
              type: "button",
              "aria-label": sort?.descending ? "Sort ascending" : "Sort descending",
            })
            .disabled(sort === null)
            .on("click", () =>
              onChange({ ...view, sort: sort && { ...sort, descending: !sort.descending } }),
            )
            .class(
              "grid size-9 shrink-0 place-items-center rounded-md hover:bg-surface-raised disabled:opacity-50",
            )
            .children(Icon(h, sort?.descending ? ArrowDownWideNarrow : ArrowUpNarrowWide)),
        ),
      ),
      h.fieldset.class(row).children(
        h.legend.class("float-start").children("Row height"),
        h.span.class("ms-auto flex rounded-md border border-line bg-canvas p-0.5").children(
          [false, true].map((value) =>
            h.label
              .key(String(value))
              .class(
                "cursor-pointer rounded px-2.5 py-1 text-[0.8125rem] font-medium text-ink-muted hover:text-ink has-checked:bg-chip has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-accent",
              )
              .children(
                h.input
                  .attrs({ type: "radio", name: "row-height" })
                  .checked(compact === value)
                  .on("change", () => onChange({ ...view, compact: value }))
                  .class("sr-only"),
                value ? "Compact" : "Regular",
              ),
          ),
        ),
      ),
      hasGroups &&
        h.div.class(row).children(
          h.span.attr("aria-hidden", "true").children("Groups"),
          Switch(h, {
            label: "Groups",
            checked: grouped,
            onToggle: (on) => onChange({ ...view, grouped: on }),
          }),
        ),
      hasGroups &&
        grouped &&
        h.div.class(row).children(
          h.span.attr("aria-hidden", "true").children("Hide empty groups"),
          Switch(h, {
            label: "Hide empty groups",
            checked: hideEmptyGroups,
            onToggle: (on) => onChange({ ...view, hideEmptyGroups: on }),
          }),
        ),
      h.fieldset.class(menuDivider + " grid grid-cols-2").children(
        h.legend
          .class("float-start col-span-2 px-3 pt-2 pb-1 text-xs text-ink-muted")
          .children("Columns"),
        columns.map(({ column, label }) =>
          h.label
            .key(column)
            .class(checkClass)
            .children(
              h.input
                .attr("type", "checkbox")
                .checked(!hiddenColumns.includes(column))
                .on("change", ({ checked }) =>
                  onChange({
                    ...view,
                    hiddenColumns: checked
                      ? hiddenColumns.filter((other) => other !== column)
                      : [...hiddenColumns, column],
                  }),
                )
                .class("size-4 shrink-0 accent-accent"),
              label,
            ),
        ),
      ),
      !Equal.equals(view, defaultView) &&
        h.div.class(menuDivider).children(
          Button(h, {
            tone: "quiet",
            className: "w-full",
            onPress: onChange(defaultView),
          }).children("Reset view"),
        ),
    ],
  });
}

export function OverviewToolbar<M, Filter extends string, Column extends string>(
  h: Html.H<M>,
  options: {
    readonly kind: MemberKind;
    readonly groups: {
      readonly choices: ReadonlyArray<GroupChoice>;
      readonly saved: boolean;
      readonly selection: GroupSelection;
      readonly folded: boolean;
      readonly onFold: (folded: boolean) => M;
      readonly onChoose: (selection: GroupSelection) => M;
      readonly onManage: M;
    };
    readonly search: {
      readonly inputRef: Renderer.Ref<HTMLInputElement>;
      readonly value: string;
      readonly onSearch: (search: string) => M;
      readonly onClear: M;
    };
    readonly filter: FilterMenuOptions<M, Filter>;
    readonly view: ViewMenuOptions<M, Column>;
    readonly several: boolean;
    readonly add: View.Content<M>;
  },
) {
  const { kind, groups, search, filter, view, several, add } = options;
  const { choices, saved, selection, folded, onFold, onChoose, onManage } = groups;
  const { grouped } = view.view;

  return h.div.class("group/toolbar flex flex-wrap items-center gap-2 max-md:gap-1.5").children(
    grouped || selection !== null || !saved
      ? h.div
          .key("groups")
          .class(
            "relative min-w-27 flex-1 max-md:group-has-[[type=search]:is(:focus,:not(:placeholder-shown))]/toolbar:hidden",
          )
          .onMount(watchOverflow().pipe(Mount.map(onFold)))
          .children(
            groupPicker(h, {
              choices: grouped || selection !== null ? choices : [],
              hasGroups: saved,
              selection,
              folded,
              onChoose,
              onManage,
            }),
          )
      : h.div.key("ungrouped").class("flex-1 max-md:hidden"),
    several && [
      SearchBox(h, {
        inputRef: search.inputRef,
        label: memberWords[kind].search,
        placeholder: "Search",
        value: search.value,
        className: "text-base max-md:min-w-10 max-md:flex-1 md:w-40 md:text-sm xl:w-56",
        onSearch: search.onSearch,
        onClear: search.onClear,
      }),
      filterMenu(h, filter),
    ],
    viewMenu(h, { ...view, hasGroups: saved }),
    add,
  );
}
