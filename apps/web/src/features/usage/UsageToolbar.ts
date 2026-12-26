import { Schema, Struct } from "effect";
import { CalendarRange, Check, ChevronDown, Download, ListFilter, Settings2, X } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Select } from "#/ui/Select.ts";
import { UsageRange, UsageView, usageColumns } from "@fleetfrog/protocol/domain/preferences";
import { UsageDay, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { ColumnList } from "../overview/ColumnList.ts";
import { dateField } from "../overview/facetFields.ts";
import { menuDivider, menuLegend, resetView } from "../overview/overviewMenus.ts";
import { describeDates, groupingLabels, groupName, extraColumns } from "./usageLabels.ts";
import { daysIn, filterNames, groupKey } from "./usageView.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { UsageColumn } from "@fleetfrog/protocol/domain/preferences";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { usageCsv } from "./usageCsv.ts";
import type { UsageNames } from "./usageLabels.ts";
import type { FilterName, UsageDays } from "./usageView.ts";

export const ColumnArrangement = Schema.Struct(
  Struct.pick(UsageView.fields, ["columns", "columnOrder"]),
);
type ColumnArrangement = typeof ColumnArrangement.Type;

const rangeLabels = {
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
  quarter: "Last 90 days",
} satisfies Record<UsageRange, string>;

const menuFilterNames = filterNames.filter((name) => name !== "branch");
type MenuFilterName = (typeof menuFilterNames)[number];

type FilterChoices = Record<MenuFilterName, ReadonlyArray<string | null>>;

const everyLabel = {
  project: "All projects",
  repository: "All repositories",
  machine: "All machines",
  model: "All models",
  agent: "All providers",
} satisfies Record<MenuFilterName, string>;

const everything = "";
const compactSelect = "max-md:[&_select]:ps-2 max-md:[&_select]:pe-6 max-md:[&>svg]:end-1 ";

const toolClass = (active: boolean) =>
  "inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md border px-3 text-sm font-medium max-md:px-2 " +
  (active
    ? "border-accent/50 bg-accent-soft text-accent-text"
    : "border-line bg-surface hover:bg-surface-raised");

function filterMenu<M>(
  h: Html.H<M>,
  options: {
    readonly triggerRef: Renderer.Ref<HTMLButtonElement>;
    readonly filters: UsageFilters;
    readonly choices: FilterChoices;
    readonly names: UsageNames;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
    readonly onFilter: (name: FilterName, id: string | null | undefined) => M;
  },
) {
  const { triggerRef, filters, choices, names, open, onOpenChange, onFilter } = options;
  const active = menuFilterNames.filter((name) => filters[name] !== undefined).length;

  return Menu(h, {
    key: "filter",
    label: active > 0 ? `Filter, ${active} active` : "Filter",
    open,
    onOpenChange,
    triggerRef,
    triggerClass: toolClass(active > 0),
    trigger: [Icon(h, ListFilter), h.span.class("max-md:hidden").children("Filter")],
    content: [
      h.div.class("grid gap-2 p-2").children(
        menuFilterNames.map((name) => {
          const chosen = filters[name];

          return h.label
            .key(name)
            .class("flex flex-wrap items-center gap-2 text-sm")
            .children(
              h.span.class("w-20").children(groupingLabels[name].label),
              Select(h, {
                tone: "soft",
                className: "grow basis-32",
                element: h.select
                  .value(chosen === undefined ? everything : groupKey(chosen))
                  .on("change", ({ value }) =>
                    onFilter(
                      name,
                      choices[name].find((id) => groupKey(id) === value),
                    ),
                  ),
                children: [
                  h.option.key(everything).attr("value", everything).children(everyLabel[name]),
                  ...choices[name].map((id) =>
                    h.option
                      .key(groupKey(id))
                      .attr("value", groupKey(id))
                      .children(groupName(name, id, names)),
                  ),
                ],
              }),
            );
        }),
      ),
    ],
  });
}

const isUsageDay = Schema.is(UsageDay);

export function rangeMenu<M>(
  h: Html.H<M>,
  options: {
    readonly range: UsageRange;
    readonly chosen: UsageDays | null;
    readonly today: string | null;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
    readonly onRange: (range: UsageRange) => M;
    readonly onDays: (days: UsageDays) => M;
  },
) {
  const { range, chosen, today, open, onOpenChange, onRange, onDays } = options;
  const label = chosen === null ? rangeLabels[range] : describeDates(chosen);
  const days = chosen ?? (today === null ? null : daysIn(range, today));

  const changeTo = (next: UsageDays) =>
    isUsageDay(next.from) && isUsageDay(next.to) && next.from <= next.to ? onDays(next) : undefined;

  return Menu(h, {
    key: "range",
    label: `Time range, ${label}`,
    open,
    onOpenChange,
    align: "start",
    triggerClass:
      toolClass(false) +
      " min-w-[min(9.25rem,100%)] max-w-full text-start tabular-nums pointer-coarse:text-base md:min-w-64",
    trigger: [
      Icon(h, CalendarRange, "text-ink-muted max-md:hidden"),
      label,
      Icon(h, ChevronDown, "ms-auto text-ink-muted"),
    ],
    content: [
      ...UsageRange.literals.map((literal) => {
        const current = chosen === null && literal === range;

        return h.button
          .key(literal)
          .attrs({ type: "button", "aria-pressed": current ? "true" : "false" })
          .on("click", onRange(literal))
          .class(menuItemClass)
          .children(rangeLabels[literal], current && Icon(h, Check, "ms-auto text-accent-text"));
      }),
      days !== null &&
        h.fieldset
          .key("days")
          .class(menuDivider)
          .children(
            h.legend.class("float-start w-full " + menuLegend).children("Custom range"),
            h.div.class("clear-both grid gap-2 px-3 pb-3 sm:grid-cols-2").children(
              dateField(h, {
                label: "From",
                value: days.from,
                min: "2000-01-01",
                max: days.to,
                onChange: (from = "") => changeTo({ ...days, from }),
              }),
              dateField(h, {
                label: "To",
                value: days.to,
                min: days.from,
                onChange: (to = "") => changeTo({ ...days, to }),
              }),
            ),
          ),
    ],
  });
}

export function UsageToolbar<M>(
  h: Html.H<M>,
  options: {
    readonly range: Parameters<typeof rangeMenu<M>>[1];
    readonly by: UsageGrouping;
    readonly filter: Parameters<typeof filterMenu<M>>[1];
    readonly view: {
      readonly columns: ReadonlyArray<UsageColumn>;
      readonly columnOrder: ReadonlyArray<UsageColumn>;
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => M;
      readonly onChange: (arrangement: ColumnArrangement) => M;
      readonly csv: ReturnType<typeof usageCsv> | null;
    };
    readonly onGroup: (by: UsageGrouping) => M;
  },
) {
  const { range, by, filter, view, onGroup } = options;
  const { filters, names, onFilter } = filter;
  const chips = filterNames.filter((name) => filters[name] !== undefined);

  return h.div.class("space-y-2").children(
    h.div.class("flex flex-wrap items-center gap-2 max-md:gap-1").children(
      rangeMenu(h, range),
      h.div
        .attrs({ role: "group", "aria-label": "Group by" })
        .class("flex gap-0.5 max-lg:hidden")
        .children(
          UsageGrouping.literals.map((grouping) =>
            h.button
              .key(grouping)
              .attrs({ type: "button", "aria-pressed": grouping === by ? "true" : "false" })
              .on("click", onGroup(grouping))
              .class(
                "inline-flex min-h-9 items-center gap-2 rounded-md border border-transparent px-3 text-sm max-xl:px-2 font-medium whitespace-nowrap hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text",
              )
              .children(
                Icon(h, groupingLabels[grouping].icon, "max-xl:hidden"),
                groupingLabels[grouping].label,
              ),
          ),
        ),
      Select(h, {
        tone: "soft",
        className: compactSelect + "lg:hidden",
        element: h.select
          .attr("aria-label", "Group by")
          .value(by)
          .on("change", ({ value }) =>
            onGroup(UsageGrouping.literals.find((literal) => literal === value) ?? by),
          ),
        children: UsageGrouping.literals.map((grouping) =>
          h.option.key(grouping).attr("value", grouping).children(groupingLabels[grouping].label),
        ),
      }),
      h.div.class("ms-auto flex gap-2 max-md:gap-1").children(
        filterMenu(h, filter),
        Menu(h, {
          key: "view",
          label: "View options",
          open: view.open,
          onOpenChange: view.onOpenChange,
          triggerClass: toolClass(false),
          trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
          content: [
            ColumnList(h, {
              title: "Extra columns",
              columns: extraColumns,
              order: view.columnOrder,
              shows: (column) => view.columns.includes(column),
              onToggle: (column, shown) =>
                view.onChange({
                  columns: usageColumns.filter((other) =>
                    other === column ? shown : view.columns.includes(other),
                  ),
                }),
              onOrder: (columnOrder) => view.onChange({ columnOrder }),
            }),
            view.csv !== null &&
              h.div
                .key("csv")
                .class(menuDivider)
                .children(
                  h.a
                    .attrs({
                      href: `data:text/csv;charset=utf-8,${encodeURIComponent(view.csv.text)}`,
                      download: view.csv.name,
                    })
                    .on("click", view.onOpenChange(false))
                    .class(menuItemClass)
                    .children(Icon(h, Download), "Download as CSV"),
                ),
            resetView(h, {
              changed: view.columnOrder.length > 0 || view.columns.length < usageColumns.length,
              onPress: view.onChange({ columns: usageColumns, columnOrder: [] }),
            }),
          ],
        }),
      ),
    ),
    chips.length > 0 &&
      h.ul
        .attr("aria-label", "Filters")
        .class("flex flex-wrap gap-2")
        .children(
          chips.map((name) => {
            const label = groupName(name, filters[name] ?? null, names);
            const { label: kind, icon } = groupingLabels[name];

            return h.li.key(name).children(
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Remove ${kind.toLowerCase()} filter, ${label}`,
                })
                .on("click", onFilter(name, undefined))
                .class(
                  "inline-flex min-h-8 items-center gap-2 rounded-md border border-accent/50 bg-accent-soft px-2.5 text-start text-[0.8125rem] font-medium wrap-anywhere text-accent-text",
                )
                .children(Icon(h, icon), label, Icon(h, X, "size-3.5")),
            );
          }),
        ),
  );
}
