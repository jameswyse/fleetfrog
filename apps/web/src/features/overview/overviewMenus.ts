import { Equal } from "effect";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Select } from "#/ui/Select.ts";
import { Switch } from "#/ui/TextField.ts";

import { ColumnList } from "./ColumnList.ts";
import { rowHeights } from "./LayoutButtons.ts";
import { editView, ViewDialog, type GroupPanel, type ViewOptions } from "./ViewDialog.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { OverviewColumn } from "./OverviewTable.ts";

export const toolClass = (active: boolean) =>
  "relative inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium max-md:min-h-11 max-md:min-w-11 max-md:justify-center max-md:px-2.5 " +
  (active
    ? "border-accent/50 bg-accent-soft text-accent-text"
    : "border-line bg-surface hover:bg-surface-raised");

export const menuRow =
  "flex min-h-11 items-center justify-between gap-2 max-sm:flex-wrap max-xs:gap-y-1 max-xs:px-0";

export const menuDivider = "border-t border-line pt-1 mt-1";

export const menuLegend =
  "px-3 pt-2 pb-1 text-xs text-ink-muted max-xs:px-0 max-xs:[&+*]:clear-both";

export function toggled<Item>(items: ReadonlyArray<Item>, item: Item, on: boolean) {
  return on ? [...items, item] : items.filter((other) => other !== item);
}

export function menuChoice<M, Value extends string>(
  h: Html.H<M>,
  options: {
    readonly legend: string;
    readonly className?: string;
    readonly choices: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
    readonly value: Value;
    readonly onChange: (value: Value) => M;
  },
) {
  const { legend, choices, value: current, onChange } = options;
  const name = legend.toLowerCase().replaceAll(" ", "-");

  return h.div
    .attrs({ role: "radiogroup", "aria-labelledby": name })
    .class(menuRow, options.className)
    .children(
      h.span.attr("id", name).children(legend),
      h.span
        .class(
          "ms-auto flex rounded-md border border-line bg-canvas p-0.5 max-sm:ms-0 max-sm:flex-wrap",
        )
        .children(
          choices.map(({ value, label }) =>
            h.label
              .key(value)
              .class(
                "max-md:inline-flex max-md:items-center cursor-pointer rounded px-2.5 py-1 text-[0.8125rem] pointer-coarse:py-1.5 font-medium text-ink-muted hover:text-ink has-checked:bg-surface has-checked:text-accent-text has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-accent",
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

interface SortChoice<M, By extends string> {
  readonly sorts: ReadonlyArray<{ readonly by: By; readonly label: string }>;
  readonly sort: Sort<By> | null;
  readonly startsAscending: By;
  readonly unsorted?: string;
  readonly onChange: (sort: Sort<By> | null) => M;
}

function sortFields<M, By extends string>(
  h: Html.H<M>,
  options: SortChoice<M, By> & {
    readonly select: Omit<Html.H<M>["select"], never>;
    readonly width: string;
  },
) {
  const { sorts, sort, startsAscending, unsorted, onChange, select, width } = options;

  return [
    Select(h, {
      tone: "soft",
      className: width,
      element: select.value(sort?.by ?? "").on("change", ({ value }) => {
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
  ];
}

export function sortControl<M, By extends string>(h: Html.H<M>, choice: SortChoice<M, By>) {
  return h.div.class(menuRow).children(
    h.label.attr("for", "overview-sort").children("Sort by"),
    h.span.class("flex min-w-0 gap-1 max-xs:w-full max-xs:flex-wrap").children(
      sortFields(h, {
        ...choice,
        select: h.select.attr("id", "overview-sort"),
        width: "w-40 max-xs:w-full sm:w-36",
      }),
    ),
  );
}

export function toolbarSort<M, By extends string>(
  h: Html.H<M>,
  choice: SortChoice<M, By> & { readonly besideSidebar: boolean },
) {
  return h.div
    .key("sort")
    .attrs({ role: "group", "aria-label": "Sort" })
    .class("flex shrink-0 gap-1", choice.besideSidebar ? "max-xl:hidden" : "max-lg:hidden")
    .children(
      sortFields(h, {
        ...choice,
        select: h.select.attr("aria-label", "Sort by"),
        width: "w-32",
      }),
    );
}

interface ViewBasics<Column extends string> {
  readonly compact: boolean;
  readonly hiddenColumns: ReadonlyArray<Column>;
  readonly columnOrder: ReadonlyArray<Column>;
}

export function DisplayOptions<M, Column extends string, V extends ViewBasics<Column>, R = never>(
  h: Html.H<M>,
  options: ViewOptions<M, V> & {
    readonly defaultView: V;
    readonly columns: ReadonlyArray<OverviewColumn<Column>>;
    readonly offers?: (column: Column) => boolean;
    readonly columnTitle?: string;
    readonly layout?: View.Children<M, R>[number];
    readonly groups?: GroupPanel<M, R>;
    readonly order?: View.Children<M, R>;
    readonly grouping?: View.Children<M, R>;
  },
) {
  const { defaultView, columns: rows, offers = () => true, order = [], grouping = [] } = options;
  const view = options.draft?.view ?? options.view;
  const onChange = (next: V) => options.onDraft(editView(options.draft, next));

  const { compact, hiddenColumns, columnOrder } = view;

  const details =
    options.phoneDetails === undefined || (options.draft?.details ?? options.phoneDetails);

  const defaults = details ? defaultView : { ...defaultView, compact, hiddenColumns, columnOrder };

  const comparable = (compared: V) => ({
    ...compared,
    hiddenColumns: compared.hiddenColumns.toSorted(),
  });

  return ViewDialog(h, {
    ...options,
    display: [
      ...order,
      options.layout ??
        (details &&
          menuChoice(h, {
            legend: "Row height",
            className: "md:hidden",
            choices: rowHeights,
            value: compact ? "compact" : "regular",
            onChange: (height) => onChange({ ...view, compact: height === "compact" }),
          })),
      ...grouping,
    ],
    stackColumns: !order.some(Boolean),
    ...(details && {
      columnPanel: [
        ColumnList(h, {
          title: options.columnTitle ?? "Columns",
          columns: rows,
          offers,
          order: columnOrder,
          shows: (column) => !hiddenColumns.includes(column),
          onToggle: (column, shown) =>
            onChange({ ...view, hiddenColumns: toggled(hiddenColumns, column, !shown) }),
          onOrder: (next) => onChange({ ...view, columnOrder: next }),
          onAll: (shown) =>
            onChange({
              ...view,
              hiddenColumns: [
                ...hiddenColumns.filter((c) => !offers(c)),
                ...rows.flatMap(({ column }) => (!shown && offers(column) ? [column] : [])),
              ],
            }),
          onReset: onChange({
            ...view,
            hiddenColumns: defaultView.hiddenColumns,
            columnOrder: defaultView.columnOrder,
          }),
        }),
      ],
    }),
    ...(!Equal.equals(comparable(view), comparable(defaults)) && {
      reset: onChange(defaults),
    }),
  });
}

export function overviewOptions<M, Column extends string, R, V extends OverviewView<Column>>(
  h: Html.H<M>,
  options: ViewOptions<M, V> & {
    readonly defaultView: V;
    readonly columns: ReadonlyArray<OverviewColumn<Column>>;
    readonly offers?: (column: Column) => boolean;
    readonly hasGroups: boolean;
    readonly actions?: View.Content<M, R>;
    readonly groups: GroupPanel<M, R>;
  },
) {
  const { defaultView, columns, offers = () => true, hasGroups } = options;
  const view = options.draft?.view ?? options.view;
  const onChange = (next: V) => options.onDraft(editView(options.draft, next));
  const { sort, grouped, hideEmptyGroups } = view;

  const sorts = [
    { by: "name" as const, label: "Name" },
    ...columns.flatMap(({ column, label }) => (offers(column) ? [{ by: column, label }] : [])),
  ];

  return DisplayOptions(h, {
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
      options.actions,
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
        h.div.class(menuRow).children(
          h.span.attr("aria-hidden", "true").children("Hide empty groups"),
          Switch(h, {
            label: "Hide empty groups",
            disabled: !grouped,
            checked: hideEmptyGroups,
            onToggle: (on) => onChange({ ...view, hideEmptyGroups: on }),
          }),
        ),
    ],
  });
}

export const addButtonClass =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-3 text-sm font-medium whitespace-nowrap text-accent-ink hover:bg-accent-hover disabled:opacity-60 max-md:min-h-11 max-md:min-w-11 max-md:px-2.5";
