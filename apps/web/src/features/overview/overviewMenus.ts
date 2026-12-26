import { Equal } from "effect";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ListFilter, Settings2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { Select } from "#/ui/Select.ts";
import { Switch } from "#/ui/TextField.ts";

import { ColumnList } from "./ColumnList.ts";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { OverviewColumn } from "./OverviewTable.ts";

export const toolClass = (active: boolean) =>
  "relative inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium max-md:min-h-11 max-md:min-w-11 max-md:justify-center max-md:px-2.5 " +
  (active
    ? "border-accent/50 bg-accent-soft text-accent-text"
    : "border-line bg-surface hover:bg-surface-raised");

export const menuRow =
  "flex min-h-11 items-center justify-between gap-3 px-3 max-xs:flex-wrap max-xs:gap-y-1 max-xs:px-0";

export const menuDivider = "border-t border-line pt-1 mt-1";

export const menuLegend =
  "px-3 pt-2 pb-1 text-xs text-ink-muted max-xs:px-0 max-xs:[&+*]:clear-both";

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
      "flex min-h-9 cursor-pointer items-center gap-2.5 rounded px-3 text-sm max-xs:gap-1.5 max-xs:px-0 hover:bg-surface-raised",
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
    readonly filters: ReadonlyArray<{ value: Filter; label: string; count: number | null }>;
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

const rowHeights = [
  { value: "regular", label: "Regular" },
  { value: "compact", label: "Compact" },
] as const;

export function menuChoice<M, Value extends string>(
  h: Html.H<M>,
  options: {
    readonly legend: string;
    readonly choices: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
    readonly value: Value;
    readonly onChange: (value: Value) => M;
  },
) {
  const { legend, choices, value: current, onChange } = options;
  const name = legend.toLowerCase().replaceAll(" ", "-");

  return h.div
    .attrs({ role: "radiogroup", "aria-labelledby": name })
    .class(menuRow)
    .children(
      h.span.attr("id", name).children(legend),
      h.span
        .class(
          "ms-auto flex rounded-md border border-line bg-canvas p-0.5 max-xs:ms-0 max-xs:flex-wrap",
        )
        .children(
          choices.map(({ value, label }) =>
            h.label
              .key(value)
              .class(
                "cursor-pointer rounded px-2.5 py-1 text-[0.8125rem] pointer-coarse:py-1.5 font-medium text-ink-muted hover:text-ink has-checked:bg-chip has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-accent",
              )
              .children(
                h.input
                  .attrs({ type: "radio", name })
                  .checked(current === value)
                  .on("change", () => onChange(value))
                  .class("sr-only"),
                label,
              ),
          ),
        ),
    );
}

export interface Sort<By extends string> {
  readonly by: By;
  readonly descending: boolean;
}

export function sortControl<M, By extends string>(
  h: Html.H<M>,
  options: {
    readonly sorts: ReadonlyArray<{ readonly by: By; readonly label: string }>;
    readonly sort: Sort<By> | null;
    readonly startsAscending: By;
    readonly unsorted?: string;
    readonly onChange: (sort: Sort<By> | null) => M;
  },
) {
  const { sorts, sort, startsAscending, unsorted, onChange } = options;

  return h.div.class(menuRow).children(
    h.label.attr("for", "overview-sort").children("Sort by"),
    h.span.class("flex min-w-0 gap-1 max-xs:w-full max-xs:flex-wrap").children(
      Select(h, {
        tone: "soft",
        className: "w-40 max-xs:w-full sm:w-36",
        element: h.select
          .attr("id", "overview-sort")
          .value(sort?.by ?? "")
          .on("change", ({ value }) => {
            const by = sorts.find((option) => option.by === value)?.by;

            return onChange(by === undefined ? null : { by, descending: by !== startsAscending });
          }),
        children: [
          unsorted !== undefined && h.option.attr("value", "").children(unsorted),
          ...sorts.map(({ by, label }) => h.option.key(by).attr("value", by).children(label)),
        ],
      }),
      h.button
        .attrs({
          type: "button",
          "aria-label": sort?.descending ? "Sort ascending" : "Sort descending",
        })
        .disabled(sort === null)
        .on("click", () => onChange(sort && { ...sort, descending: !sort.descending }))
        .class(
          "grid size-9 shrink-0 place-items-center rounded-md hover:bg-surface-raised disabled:opacity-50",
        )
        .children(Icon(h, sort?.descending ? ArrowDownWideNarrow : ArrowUpNarrowWide)),
    ),
  );
}

export function resetView<M>(h: Html.H<M>, { changed, onPress }: { changed: boolean; onPress: M }) {
  return h.div
    .key("reset")
    .class(menuDivider)
    .children(
      Button(h, {
        tone: "quiet",
        className: "w-full",
        disabled: !changed,
        focusableWhenDisabled: true,
        onPress,
      }).children("Reset view"),
    );
}

interface ViewBasics<Column extends string> {
  readonly compact: boolean;
  readonly hiddenColumns: ReadonlyArray<Column>;
  readonly columnOrder: ReadonlyArray<Column>;
}

export function ViewMenu<M, Column extends string, V extends ViewBasics<Column>, R = never>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly view: V;
    readonly defaultView: V;
    readonly columns: ReadonlyArray<OverviewColumn<Column>> | null;
    readonly offers?: (column: Column) => boolean;
    readonly order?: View.Children<M, R>;
    readonly grouping?: View.Children<M, R>;
    readonly onChange: (view: V) => M;
  },
) {
  const {
    view,
    defaultView,
    columns: rows,
    offers = () => true,
    order = [],
    grouping = [],
    onChange,
  } = options;

  const { compact, hiddenColumns, columnOrder } = view;

  const comparable = (compared: V) => ({
    ...compared,
    hiddenColumns: compared.hiddenColumns.toSorted(),
  });

  return Menu(h, {
    key: "view",
    label: "View options",
    open: options.open,
    onOpenChange: options.onOpenChange,
    triggerClass: toolClass(false),
    trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
    content: [
      ...order,
      rows !== null &&
        menuChoice(h, {
          legend: "Row height",
          choices: rowHeights,
          value: compact ? "compact" : "regular",
          onChange: (height) => onChange({ ...view, compact: height === "compact" }),
        }),
      ...grouping,
      rows !== null &&
        h.div.class(menuDivider).children(
          ColumnList(h, {
            title: "Columns",
            columns: rows,
            offers,
            order: columnOrder,
            shows: (column) => !hiddenColumns.includes(column),
            onToggle: (column, shown) =>
              onChange({ ...view, hiddenColumns: toggled(hiddenColumns, column, !shown) }),
            onOrder: (next) => onChange({ ...view, columnOrder: next }),
          }),
        ),
      resetView(h, {
        changed: !Equal.equals(comparable(view), comparable(defaultView)),
        onPress: onChange(defaultView),
      }),
    ],
  });
}

export function overviewViewMenu<M, Column extends string>(
  h: Html.H<M>,
  options: OpenState<M> & {
    readonly view: OverviewView<Column>;
    readonly defaultView: OverviewView<Column>;
    readonly columns: ReadonlyArray<OverviewColumn<Column>>;
    readonly offers?: (column: Column) => boolean;
    readonly hasGroups: boolean;
    readonly onChange: (view: OverviewView<Column>) => M;
  },
) {
  const { view, defaultView, columns, offers = () => true, hasGroups, onChange } = options;
  const { sort, grouped, hideEmptyGroups } = view;

  const sorts = [
    { by: "name" as const, label: "Name" },
    ...columns.flatMap(({ column, label }) => (offers(column) ? [{ by: column, label }] : [])),
  ];

  return ViewMenu(h, {
    ...options,
    order: [
      sortControl(h, {
        sorts,
        sort,
        startsAscending: "name",
        ...(defaultView.sort === null && { unsorted: "Default order" }),
        onChange: (next) => onChange({ ...view, sort: next }),
      }),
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
