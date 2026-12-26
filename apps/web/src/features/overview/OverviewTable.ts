import { ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, type IconNode } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { sectionBody, sectionHeading } from "#/ui/sectionBand.ts";
import { sharedElement } from "#/ui/sharedElement.ts";

import { groupIcon } from "../groups/groupIcon.ts";
import { memberWords, type MemberKind } from "../groups/groupMembers.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

import type { Group } from "../groups/groupCommands.ts";
import type { Sort } from "./overviewMenus.ts";
import type { OverviewSection } from "./overviewSections.ts";

export interface OverviewColumn<Column extends string> {
  readonly column: Column;
  readonly label: string;
  readonly heading?: string;
  readonly icon?: IconNode;
}

const grid =
  "grid grid-cols-6 gap-x-3 @max-machines:grid-flow-dense ps-4 pe-8 max-xs:ps-3 max-xs:pe-4 @md:gap-x-4 @md:pe-10 @min-[68rem]:gap-x-7 @min-[68rem]:ps-6 @min-[68rem]:pe-12 ";

export const overviewGrids = {
  even:
    grid +
    "@machines:grid-flow-col @machines:auto-cols-[minmax(0,1fr)] @machines:grid-cols-[minmax(12rem,1.7fr)] @min-[64rem]:grid-cols-[minmax(12rem,2.75fr)]",
  wideName: grid + "@machines:flex",
};

export const overviewCell = "min-w-0 max-xs:col-span-full max-xs:text-start @machines:col-span-1 ";

export const stackedNameCell = overviewCell + "@max-machines:-order-2 ";
export const besideStackedName = "@max-machines:-order-1 ";

export function detailNote(compact: boolean) {
  return (
    "text-[0.8125rem] leading-snug text-ink-muted " +
    (compact ? "hidden " : "block truncate max-xs:line-clamp-4 ")
  );
}

export function emptyOverviewCell<M>(h: Html.H<M>, column: string) {
  return h.span.key(column).class("hidden @machines:block");
}

const densities = {
  regular: "gap-y-3 py-3 @machines:min-h-17 @machines:py-2",
  compact: "gap-y-1 py-1.5 @machines:min-h-11 @machines:py-1",
  nested: "min-h-(--nested-row) content-center @max-machines:py-1.5",
} as const;

interface OverviewLinkOptions<M, R> {
  readonly id: string;
  readonly href: string;
  readonly label: string;
  readonly describedBy?: string;
  readonly grid?: keyof typeof overviewGrids;
  readonly identity: View.Content<M>;
  readonly cells: ReadonlyArray<View.Content<M, R>>;
}

export const overviewRow = (density: keyof typeof densities, columns: keyof typeof overviewGrids) =>
  overviewGrids[columns] + " relative items-center text-sm " + densities[density];

export function OverviewLink<M, R = never>(
  h: Html.H<M>,
  options: OverviewLinkOptions<M, R> & { readonly density: keyof typeof densities },
) {
  const {
    id,
    href,
    label,
    describedBy,
    density,
    grid: columns = "even",
    identity,
    cells,
  } = options;

  const cellsId = "row-" + id;

  return h.a
    .attrs({
      href,
      "aria-label": label,
      "aria-describedby": describedBy === undefined ? cellsId : `${describedBy} ${cellsId}`,
    })
    .class(
      overviewRow(density, columns) +
        " group hover:bg-surface-raised focus-visible:-outline-offset-2",
    )
    .children(
      identity,
      h.span.attr("id", cellsId).class("contents").children(cells),
      Icon(
        h,
        ChevronRight,
        "absolute end-2.5 top-1/2 max-xs:end-1 @md:end-3.5 -translate-y-1/2 text-ink-muted group-hover:text-accent-text @min-[68rem]:end-5 rtl:-scale-x-100",
      ),
    );
}

const listedRow = "border-line not-first:border-t";

export function OverviewPlainRow<M>(
  h: Html.H<M>,
  {
    id,
    compact,
    identity,
    cells,
  }: Pick<OverviewLinkOptions<M, never>, "id" | "identity" | "cells"> & {
    readonly compact: boolean;
  },
) {
  return h.li
    .key(id)
    .class(listedRow)
    .children(
      h.div
        .class(overviewRow(compact ? "compact" : "regular", "even"))
        .children(identity, ...cells),
    );
}

export function OverviewRow<M, R = never>(
  h: Html.H<M>,
  { compact, ...options }: OverviewLinkOptions<M, R> & { readonly compact: boolean },
) {
  return h.li
    .key(options.id)
    .class(listedRow)
    .children(OverviewLink(h, { ...options, density: compact ? "compact" : "regular" }));
}

export function sortButton<M, By extends string>(
  h: Html.H<M>,
  options: {
    readonly column: OverviewColumn<By>;
    readonly sort: Sort<By> | null;
    readonly defaultSort: Sort<By> | null;
    readonly className?: string;
    readonly onSort: (sort: Sort<By> | null) => M;
  },
) {
  const { sort, defaultSort, className = "", onSort } = options;
  const { column, label, heading = label, icon } = options.column;

  const descending = sort?.by === column ? sort.descending : null;

  const [direction, next, arrow] =
    descending === null
      ? (["", { by: column, descending: true }, ArrowDownUp] as const)
      : descending
        ? ([", currently descending", { by: column, descending: false }, ArrowDown] as const)
        : ([", currently ascending", defaultSort, ArrowUp] as const);

  return h.button
    .key(column)
    .attrs({ type: "button", "aria-label": `Sort by ${label}${direction}` })
    .on("click", onSort(next))
    .class(
      "group/sort hidden min-h-8 items-center gap-1.5 justify-self-start rounded text-[0.8125rem] font-medium whitespace-nowrap hover:text-accent-text @machines:flex " +
        className +
        (descending === null ? "text-ink-muted" : "text-ink"),
    )
    .children(
      icon !== undefined && Icon(h, icon, "size-3.75 opacity-70"),
      heading,
      Icon(
        h,
        arrow,
        "size-3.25 " +
          (descending === null
            ? "opacity-0 group-hover/sort:opacity-70 group-focus-visible/sort:opacity-70"
            : ""),
      ),
    );
}

const columnLabel =
  "hidden min-h-8 items-center gap-1.5 justify-self-start text-[0.8125rem] font-medium whitespace-nowrap @machines:flex ";

export function columnHeading<M>(h: Html.H<M>, { column, label, icon }: OverviewColumn<string>) {
  return h.span
    .key(column)
    .class(columnLabel + "text-ink-muted")
    .children(icon !== undefined && Icon(h, icon, "size-3.75 opacity-70"), label);
}

function groupHeading<M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly group: Group | null;
    readonly title: string;
    readonly count: number;
  },
) {
  const { id, group, title, count } = options;

  return h.div
    .class(
      overviewCell + "col-span-6 flex min-h-9 items-center gap-2.5 max-xs:flex-wrap max-xs:gap-y-0",
    )
    .children(
      group !== null && groupIcon(h, group, "size-4.5"),
      h.h2
        .attr("id", id)
        .class("flex min-w-0 items-baseline gap-2 text-base font-semibold max-xs:flex-wrap")
        .children(
          h.span
            .class("shared-element truncate")
            .onMount(sharedElement({ name: id }))
            .children(title),
          h.span.class("text-sm font-normal text-ink-muted tabular-nums").children(String(count)),
        ),
    );
}

export function overviewGroup<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly group: Group | null;
    readonly title: string;
    readonly count: number;
    readonly headings: ReadonlyArray<View.Content<M>>;
    readonly content: View.Content<M, R>;
  },
) {
  const { headings, content, ...heading } = options;

  return h.section
    .key(heading.id)
    .attrs({
      "aria-labelledby": heading.id,
      "data-color": heading.group?.color ?? "none",
    })
    .children(
      h.div
        .class(`${overviewGrids.even} ${sectionHeading}`)
        .children(groupHeading(h, heading), ...headings),
      content,
    );
}

export function OverviewTable<
  M,
  Item,
  Column extends string,
  Shown extends OverviewColumn<Column>,
  R = never,
>(
  h: Html.H<M>,
  options: {
    readonly kind: MemberKind;
    readonly section: OverviewSection<Item>;
    readonly title: string;
    readonly columns: ReadonlyArray<Shown>;
    readonly hasColumn?: (item: Item, column: Shown) => boolean;
    readonly sort: OverviewView<Column>["sort"];
    readonly defaultSort: OverviewView<Column>["sort"];
    readonly row: (item: Item) => View.Content<M, R>;
    readonly onSort: (sort: OverviewView<Column>["sort"]) => M;
    readonly onChooseMembers: (group: Group) => M;
  },
) {
  const {
    kind,
    section,
    title,
    columns,
    hasColumn = () => true,
    sort,
    defaultSort,
    row,
    onSort,
    onChooseMembers,
  } = options;

  const { group, items } = section;
  const words = memberWords[kind];
  const headingId = `${kind}s-${group?.id ?? "other"}`;

  return overviewGroup(h, {
    id: headingId,
    group,
    title,
    count: items.length,
    headings:
      items.length === 0
        ? []
        : columns.map((column) =>
            items.some((item) => hasColumn(item, column))
              ? sortButton<M, Column | "name">(h, { column, sort, defaultSort, onSort })
              : emptyOverviewCell(h, column.column),
          ),
    content:
      items.length === 0 && group !== null
        ? h.div
            .class(
              "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-b-xl border border-dashed border-line px-4 py-4 text-sm text-ink-muted",
            )
            .children(
              words.emptyGroup,
              h.button
                .attr("type", "button")
                .on("click", onChooseMembers(group))
                .class("font-medium text-accent-text hover:underline")
                .children(words.choose),
            )
        : h.ul.class(sectionBody).children(items.map(row)),
  });
}
