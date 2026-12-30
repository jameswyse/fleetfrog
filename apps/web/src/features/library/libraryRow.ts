import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionHeading } from "#/ui/sectionBand.ts";

import { shownColumns } from "../overview/columnOrder.ts";
import {
  overviewCell,
  overviewGrids,
  OverviewRow,
  sortButton,
  type OverviewColumn,
  type RowMenu,
} from "../overview/OverviewTable.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { instant, projectOf } from "../sessions/sessionsView.ts";
import { foundTitle, matchId, matchNote } from "./foundText.ts";
import { dragsAs } from "./libraryDrag.ts";
import {
  archivedNote,
  decisionMark,
  decisionNote,
  latestDecision,
  latestResults,
  kindLabel,
  makerName,
  missingNote,
  pinnedMark,
  resultMark,
  resultNote,
  versionLabel,
} from "./libraryLabels.ts";
import { rowPicture } from "./libraryPicture.ts";
import { kinds } from "./libraryTypes.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryColumn, LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryListing, LibrarySort } from "@fleetfrog/protocol/library/libraryItem";

import type { SessionPlaces } from "../sessions/sessionsView.ts";

export const libraryTableColumns = [
  { column: "project", label: "Project" },
  { column: "version", label: "Version" },
  { column: "machine", label: "Machine" },
  { column: "files", label: "Files" },
  { column: "size", label: "Size" },
  { column: "saved", label: "Saved" },
] as const satisfies ReadonlyArray<OverviewColumn<LibraryColumn>>;

const nameWidth = "@machines:min-w-64 @machines:grow @machines:basis-120 ";

const columnWidths = {
  project: "@machines:basis-44 ",
  version: "@machines:basis-40 ",
  machine: "@machines:basis-40 ",
  files: "@machines:basis-18 @machines:shrink-0 ",
  size: "@machines:basis-20 @machines:shrink-0 ",
  saved: "@machines:basis-28 @machines:shrink-0 ",
} satisfies Record<LibraryColumn, string>;

export const sortable = [
  { by: "saved", label: "Saved" },
  { by: "title", label: "Title" },
  { by: "files", label: "Files" },
  { by: "size", label: "Size" },
] as const satisfies ReadonlyArray<{ by: LibrarySort["by"]; label: string }>;

const sortOf = (column: LibraryColumn) => sortable.find(({ by }) => by === column);

export function libraryHeader<M>(
  h: Html.H<M>,
  options: {
    readonly view: LibraryView;
    readonly heading: "h2" | "h3";
    readonly defaultSort: LibrarySort;
    readonly onSort: ((sort: LibrarySort) => M) | null;
  },
) {
  const { view, heading, defaultSort, onSort } = options;

  return h.div.class(`${overviewGrids.wideName} ${sectionHeading}`).children(
    h[heading]
      .attr("id", "library-items")
      .class(
        overviewCell +
          nameWidth +
          "col-span-6 flex min-h-9 items-center gap-2 text-base font-semibold",
      )
      .children("Items"),
    shownColumns(libraryTableColumns, view).map(({ column, label }) => {
      const sorted = sortOf(column);

      return sorted === undefined || onSort === null
        ? h.span
            .key(column)
            .attr("aria-hidden", "true")
            .class(
              columnWidths[column] +
                "hidden text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted @machines:block",
            )
            .children(label)
        : sortButton(h, {
            column: { column: sorted.by, label },
            sort: view.sort,
            defaultSort,
            className: columnWidths[column],
            onSort: (sort) => onSort(sort ?? defaultSort),
          });
    }),
  );
}

interface ItemRowOptions<M> {
  readonly places: SessionPlaces;
  readonly icons: ReadonlyArray<PicturedMachine>;
  readonly view: LibraryView;
  readonly simple: boolean;
  readonly available: boolean;
  readonly project: typeof ProjectId.Type | null;
  readonly typed: string;
  readonly menu: Pick<RowMenu<M>, "area" | "drag">;
}

export function libraryRow<M>(
  h: Html.H<M>,
  item: LibraryListing,
  {
    places,
    icons,
    view,
    simple,
    available,
    project,
    typed,
    menu: { area, drag },
  }: ItemRowOptions<M>,
) {
  const { compact } = view;
  const results = latestResults(item);

  const result =
    results.find(({ confirmed }) => confirmed || !compact) ?? (simple ? results[0] : undefined);

  const decision = latestDecision(item);
  const saved = instant(item.savedAt);
  const maker = makerName(places, item);

  const savedTime = saved !== null && [
    h.span.class("sr-only").children("Saved "),
    RelativeTime(h, { key: item.item, props: { at: saved } }),
  ];

  const cell = (column: LibraryColumn, className: string) =>
    h.span.key(column).class("min-w-0 truncate " + columnWidths[column] + className);

  const cells = {
    project: () =>
      cell("project", "").children(ProjectLabel(h, item.item, projectOf(places, item.project))),
    version: () =>
      cell("version", "tabular-nums" + (compact ? " flex items-center gap-1.5" : "")).children(
        versionLabel(item.version),
        result && (compact ? resultMark : resultNote)(h, result),
        decision && (compact ? decisionMark : decisionNote)(h, decision),
      ),
    machine: () =>
      cell("machine", "text-ink-muted").children(
        MachineLabel(h, {
          layout: "cell",
          key: item.item,
          id: item.source?.machine ?? item.reportedOrigin?.machine ?? null,
          name: [
            h.bdi.attr("title", maker).children(maker),
            item.savedBy !== null &&
              !item.savedByLabel &&
              !item.reportedOrigin &&
              item.source === null &&
              h.span.class("@machines:sr-only").children(" machine"),
          ],
          machines: icons,
        }),
      ),
    files: () => cell("files", "text-ink-muted tabular-nums").children(plural(item.files, "file")),
    size: () => cell("size", "text-ink-muted tabular-nums").children(formatBytes(item.size)),
    saved: () => cell("saved", "text-ink-muted tabular-nums").children(savedTime),
  } satisfies Record<LibraryColumn, () => View.Content<M>>;

  const shown = simple ? [] : shownColumns(libraryTableColumns, view);

  const details = h.span.attr("id", "kind-" + item.item);

  const summary = simple
    ? details
        .class("block text-[0.8125rem] leading-snug text-ink-muted")
        .children(
          h.span
            .class("flex flex-wrap items-center gap-x-1.5 tabular-nums")
            .children(
              h.span.children(kinds[item.kind].name, " · ", versionLabel(item.version)),
              result && resultMark(h, result),
              decision && decisionMark(h, decision),
              savedTime && h.span.class("ms-auto").children(savedTime),
            ),
          !view.hiddenColumns.includes("project") &&
            ProjectLabel(h, item.item, projectOf(places, item.project)),
          item.filesMissing && missingNote(h),
          item.archived && archivedNote(h, item.archived),
        )
    : details
        .class(
          "block truncate text-[0.8125rem] leading-snug text-ink-muted " +
            (compact ? "@machines:shrink-0" : ""),
        )
        .children(
          compact ? kinds[item.kind].name : kindLabel(item),
          item.filesMissing && [" · ", missingNote(h)],
        );

  return OverviewRow(h, {
    id: item.item,
    href: AppRoute.LibraryItem.href({
      params: { item: item.item },
      search: openedFrom(project),
    }),
    label: item.title,
    describedBy: `kind-${item.item} ${matchId(item)}`,
    compact,
    menu: {
      area,
      ...(drag !== undefined && !item.archived && { drag, dragAcross: dragsAs(item) }),
    },
    grid: "wideName",
    identity: h.span
      .class(
        overviewCell +
          nameWidth +
          (simple
            ? "col-span-6 flex min-h-11 items-center gap-3 @max-[15rem]:flex-col @max-[15rem]:items-start @max-[15rem]:gap-1"
            : "col-span-6 flex items-center gap-3.5 max-xs:flex-col max-xs:items-start max-xs:gap-1.5"),
      )
      .children(
        rowPicture(h, item, { available, compact }),
        h.span.class(simple ? "min-w-0 flex-1" : "min-w-0").children(
          h.span
            .class(compact ? "block @machines:flex @machines:items-baseline @machines:gap-2.5" : "")
            .children(
              h.span
                .attr("dir", "auto")
                .class(
                  "leading-snug font-semibold text-ink group-hover:text-accent-text " +
                    (simple
                      ? "line-clamp-2 wrap-anywhere text-[0.9375rem] max-xs:line-clamp-4"
                      : compact
                        ? "block truncate text-[0.9375rem]"
                        : "line-clamp-2 text-base @machines:block @machines:truncate"),
                )
                .children(item.pinned && pinnedMark(h), foundTitle(h, item, typed)),
              summary,
              !simple && item.archived && archivedNote(h, item.archived),
            ),
          matchNote(h, item, typed),
        ),
      ),
    cells:
      shown.length === 0
        ? []
        : [
            h.span
              .key("cells")
              .class(
                "contents @max-machines:col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:gap-x-3 @max-machines:gap-y-0.5 @max-machines:text-[0.8125rem] " +
                  (compact
                    ? "@max-machines:-mt-1 @max-machines:ps-15 max-xs:ps-0"
                    : "@max-machines:-mt-2 @max-machines:ps-22.5 max-xs:ps-0"),
              )
              .children(shown.map(({ column }) => cells[column]())),
          ],
  });
}
