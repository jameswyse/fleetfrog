import { Schema, Struct } from "effect";
import { ArrowRight, Download, Settings2 } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { Select } from "#/ui/Select.ts";
import { UsageView, usageColumns } from "@fleetfrog/protocol/domain/preferences";
import { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { ColumnList } from "../overview/ColumnList.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { menuDivider, toolClass } from "../overview/overviewMenus.ts";
import { editView, ViewDialog, type ViewDraft } from "../overview/ViewDialog.ts";
import { groupingLabels, extraColumns } from "./usageLabels.ts";

import type { Html } from "effect/ui/html";

import type { UsageColumn } from "@fleetfrog/protocol/domain/preferences";

import type { DatesField, FieldId } from "../overview/filters/filterFields.ts";
import type { PageFilter } from "../overview/filters/pageFilters.ts";
import type { usageCsv } from "./usageCsv.ts";

export const ColumnArrangement = Schema.Struct(
  Struct.pick(UsageView.fields, ["columns", "columnOrder"]),
);
type ColumnArrangement = typeof ColumnArrangement.Type;

interface ViewOptions<M> {
  readonly columns: ReadonlyArray<UsageColumn>;
  readonly columnOrder: ReadonlyArray<UsageColumn>;
  readonly draft: ViewDraft<ColumnArrangement>;
  readonly onDraft: (draft: ViewDraft<ColumnArrangement>) => M;
  readonly onApply: (arrangement: ColumnArrangement) => M;
  readonly usageHref: string | null;
  readonly csv: ReturnType<typeof usageCsv> | null;
}

function groupBy<M>(
  h: Html.H<M>,
  by: UsageGrouping,
  onGroup: (by: UsageGrouping) => M,
  withinProject: boolean,
  hasFast: boolean,
) {
  return h.label
    .key("grouping")
    .class("flex min-w-0 items-center gap-2 text-sm text-ink-muted max-md:me-auto")
    .children(
      h.span.class("@max-[22rem]/page:sr-only").children("Group by"),
      Select(h, {
        tone: "soft",
        className: "text-ink max-md:[&_select]:min-h-11",
        element: h.select
          .attr("aria-label", "Group by")
          .value(by)
          .on("change", ({ value }) =>
            onGroup(UsageGrouping.literals.find((literal) => literal === value) ?? by),
          ),
        children: UsageGrouping.literals
          .filter((value) => value !== "speed" || hasFast || by === "speed")
          .filter((value) => !withinProject || value !== "project")
          .map((grouping) =>
            h.option.key(grouping).attr("value", grouping).children(groupingLabels[grouping].label),
          ),
      }),
    );
}

function viewOptions<M>(h: Html.H<M>, by: UsageGrouping, view: ViewOptions<M>) {
  const current = { columns: view.columns, columnOrder: view.columnOrder };

  const openUsage =
    view.usageHref !== null &&
    h.a
      .key("usage")
      .attr("href", view.usageHref)
      .class(menuItemClass)
      .children(Icon(h, ArrowRight), "Open Usage");

  const download =
    view.csv !== null &&
    h.a
      .key("download")
      .attrs({
        href: `data:text/csv;charset=utf-8,${encodeURIComponent(view.csv.text)}`,
        download: view.csv.name,
      })
      .class(menuItemClass)
      .children(Icon(h, Download), "Download as CSV");

  if (by === "type") {
    return Menu(h, {
      key: "type-actions",
      label: "View options",
      open: view.draft !== null,
      onOpenChange: (open) => view.onDraft(open ? editView(null, current) : null),
      triggerClass: toolClass(false),
      trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
      content: [
        openUsage,
        download ||
          h.span
            .attr("aria-disabled", "true")
            .class(menuItemClass)
            .children(Icon(h, Download), "Download as CSV"),
      ],
    });
  }

  const { columns = usageColumns, columnOrder = [] } = view.draft?.view ?? current;

  const change = (next: ColumnArrangement) =>
    view.onDraft(editView(view.draft, { columns, columnOrder, ...next }));

  return ViewDialog(h, {
    ...view,
    view: current,
    resetLabel: "Reset columns",
    ...((columnOrder.length > 0 || columns.length < usageColumns.length) && {
      reset: change({ columns: usageColumns, columnOrder: [] }),
    }),
    display: [
      ColumnList(h, {
        title: "Extra columns",
        columns: extraColumns,
        order: columnOrder,
        onAll: (shown) => change({ columns: shown ? usageColumns : [] }),
        shows: (column) => columns.includes(column),
        onToggle: (column, shown) =>
          change({
            columns: usageColumns.filter((other) =>
              other === column ? shown : columns.includes(other),
            ),
          }),
        onOrder: (next) => change({ columnOrder: next }),
      }),
      openUsage,
      download && h.div.key("csv").class(menuDivider).children(download),
    ],
  });
}

export function UsageToolbar<M>(
  h: Html.H<M>,
  options: {
    readonly summary: string | null;
    readonly outdated: boolean;
    readonly period: PageFilter<M, DatesField>;
    readonly filters: ReadonlyArray<PageFilter<M> | false>;
    readonly by: UsageGrouping;
    readonly hasFast: boolean;
    readonly view: ViewOptions<M>;
    readonly onGroup: (by: UsageGrouping) => M;
    readonly onClear: M;
    readonly onOpened: (field: FieldId | null) => M;
  },
) {
  const { summary, outdated, period, filters, by, view, onGroup, onClear, onOpened } = options;

  return FilterBar(h, {
    key: "toolbar",
    shown: true,
    status: { text: summary, hint: null, note: null, searching: false, outdated },
    period,
    filters,
    search: null,
    grouping: [groupBy(h, by, onGroup, view.usageHref !== null, options.hasFast)],
    actions: [viewOptions(h, by, view)],
    onClear,
    onOpened,
  });
}
