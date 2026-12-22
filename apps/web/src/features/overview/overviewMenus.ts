import { Equal } from "effect";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ListFilter, Settings2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { Select } from "#/ui/Select.ts";
import { Switch } from "#/ui/TextField.ts";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { OverviewColumn } from "./OverviewTable.ts";

export const toolClass = (active: boolean) =>
  "relative inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium max-md:px-2.5 " +
  (active
    ? "border-accent/50 bg-accent-soft text-accent-text"
    : "border-line bg-surface hover:bg-surface-raised");

export const menuRow = "flex min-h-11 items-center justify-between gap-3 px-3";
export const menuDivider = "border-t border-line pt-1 mt-1";
export const menuLegend = "px-3 pt-2 pb-1 text-xs text-ink-muted";

interface OpenState<M> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => M;
}

export function menuCheck<M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly checked: boolean;
    readonly count?: number | null;
    readonly onChange: (checked: boolean) => M;
  },
) {
  const { id, label, checked, count, onChange } = options;

  return h.label
    .key(id)
    .class(
      "flex min-h-9 cursor-pointer items-center gap-2.5 rounded px-3 text-sm hover:bg-surface-raised",
    )
    .children(
      h.input
        .attr("type", "checkbox")
        .checked(checked)
        .on("change", (event) => onChange(event.checked))
        .class("size-4 shrink-0 accent-accent"),
      label,
      count !== undefined &&
        count !== null &&
        h.span.class("ms-auto text-ink-muted tabular-nums").children(count.toLocaleString()),
    );
}

export function toggled<Item>(items: ReadonlyArray<Item>, item: Item, on: boolean) {
  return on ? [...items, item] : items.filter((other) => other !== item);
}

export function FilterMenu<M, R = never>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly active: number;
    readonly triggerRef?: Renderer.Ref<HTMLButtonElement>;
    readonly onClear: M;
    readonly content: View.Children<M, R>;
  },
) {
  const { active, triggerRef, open, onOpenChange, onClear, content } = options;
  const filtering = active > 0;

  return Menu(h, {
    key: "filter",
    label: filtering ? `Filter, ${active} active` : "Filter",
    ...(triggerRef && { triggerRef }),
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
          .children(String(active)),
    ],
    content: [
      ...content,
      filtering &&
        h.div
          .key("clear")
          .class(menuDivider)
          .children(
            Button(h, { tone: "quiet", className: "w-full", onPress: onClear }).children(
              "Clear filters",
            ),
          ),
    ],
  });
}

export function overviewFilterMenu<M, Filter extends string>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly legend: string;
    readonly filters: ReadonlyArray<{ value: Filter; label: string; count: number }>;
    readonly active: ReadonlyArray<Filter>;
    readonly onChange: (filters: ReadonlyArray<Filter>) => M;
  },
) {
  const { legend, filters, active, open, onOpenChange, onChange } = options;

  return FilterMenu(h, {
    active: active.length,
    open,
    onOpenChange,
    onClear: onChange([]),
    content: [
      h.fieldset.children(
        h.legend.class(menuLegend).children(legend),
        filters.map(({ value, label, count }) =>
          menuCheck(h, {
            id: value,
            label,
            count,
            checked: active.includes(value),
            onChange: (checked) => onChange(toggled(active, value, checked)),
          }),
        ),
      ),
    ],
  });
}

interface ViewBasics<Column extends string> {
  readonly compact: boolean;
  readonly hiddenColumns: ReadonlyArray<Column>;
}

export function ViewMenu<M, Column extends string, V extends ViewBasics<Column>, R = never>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly view: V;
    readonly defaultView: V;
    readonly columns: ReadonlyArray<OverviewColumn<Column>>;
    readonly order?: View.Children<M, R>;
    readonly grouping?: View.Children<M, R>;
    readonly onChange: (view: V) => M;
  },
) {
  const { view, defaultView, columns, order = [], grouping = [], onChange } = options;
  const { compact, hiddenColumns } = view;

  return Menu(h, {
    key: "view",
    label: "View options",
    open: options.open,
    onOpenChange: options.onOpenChange,
    triggerClass: toolClass(false),
    trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
    content: [
      ...order,
      h.fieldset.class(menuRow).children(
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
      ...grouping,
      h.fieldset.class(menuDivider + " grid grid-cols-2").children(
        h.legend.class("float-start col-span-2 " + menuLegend).children("Columns"),
        columns.map(({ column, label }) =>
          menuCheck(h, {
            id: column,
            label,
            checked: !hiddenColumns.includes(column),
            onChange: (checked) =>
              onChange({ ...view, hiddenColumns: toggled(hiddenColumns, column, !checked) }),
          }),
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

export function overviewViewMenu<M, Column extends string>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly view: OverviewView<Column>;
    readonly defaultView: OverviewView<Column>;
    readonly columns: ReadonlyArray<OverviewColumn<Column>>;
    readonly hasGroups: boolean;
    readonly onChange: (view: OverviewView<Column>) => M;
  },
) {
  const { view, defaultView, columns, hasGroups, onChange } = options;
  const { sort, grouped, hideEmptyGroups } = view;
  const sorts = [{ column: "name" as const, label: "Name" }, ...columns];

  return ViewMenu(h, {
    ...options,
    order: [
      h.div.class(menuRow).children(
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
    ],
    grouping: [
      hasGroups &&
        h.div.class(menuRow).children(
          h.span.attr("aria-hidden", "true").children("Groups"),
          Switch(h, {
            label: "Groups",
            checked: grouped,
            onToggle: (on) => onChange({ ...view, grouped: on }),
          }),
        ),
      hasGroups &&
        grouped &&
        h.div.class(menuRow).children(
          h.span.attr("aria-hidden", "true").children("Hide empty groups"),
          Switch(h, {
            label: "Hide empty groups",
            checked: hideEmptyGroups,
            onToggle: (on) => onChange({ ...view, hideEmptyGroups: on }),
          }),
        ),
    ],
  });
}
