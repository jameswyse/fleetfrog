import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { MachineCell } from "#/ui/machineIcons/MachineCell.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionHeading } from "#/ui/sectionBand.ts";
import { libraryColumns } from "@fleetfrog/protocol/domain/preferences";

import {
  overviewCell,
  overviewGrids,
  OverviewRow,
  sortButton,
  type OverviewColumn,
} from "../overview/OverviewTable.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { projectLabel } from "../sessions/sessionRow.ts";
import { instant, projectOf } from "../sessions/sessionsView.ts";
import { foundTitle, matchId, matchNote } from "./foundText.ts";
import {
  archivedNote,
  confirmedTick,
  decisionMark,
  decisionNote,
  latestDecision,
  latestResults,
  kindLabel,
  makerName,
  missingNote,
  pinnedMark,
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
    readonly found: number | null;
    readonly view: LibraryView;
    readonly heading: "h2" | "h3";
    readonly defaultSort: LibrarySort;
    readonly onSort: ((sort: LibrarySort) => M) | null;
  },
) {
  const { found, view, heading, defaultSort, onSort } = options;

  return h.div.class(`${overviewGrids.wideName} ${sectionHeading}`).children(
    h[heading]
      .attr("id", "library-items")
      .class(
        overviewCell +
          nameWidth +
          "col-span-6 flex min-h-9 items-center gap-2 text-base font-semibold",
      )
      .children(
        "Items",
        found !== null &&
          h.span
            .class("text-sm font-normal text-ink-muted tabular-nums")
            .children(found.toLocaleString()),
      ),
    libraryTableColumns.flatMap(({ column, label }) => {
      if (view.hiddenColumns.includes(column)) {
        return [];
      }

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

interface ItemRowOptions {
  readonly places: SessionPlaces;
  readonly icons: ReadonlyArray<PicturedMachine>;
  readonly view: LibraryView;
  readonly available: boolean;
  readonly project: typeof ProjectId.Type | null;
  readonly typed: string;
}

export function libraryRow<M>(
  h: Html.H<M>,
  item: LibraryListing,
  { places, icons, view: { compact, hiddenColumns }, available, project, typed }: ItemRowOptions,
) {
  const result = latestResults(item).find(({ confirmed }) => confirmed || !compact);
  const decision = latestDecision(item);
  const saved = instant(item.savedAt);

  const cell = (column: LibraryColumn, className: string) =>
    h.span.key(column).class("min-w-0 truncate " + columnWidths[column] + className);

  const cells = {
    project: () =>
      cell("project", "").children(projectLabel(h, item.item, projectOf(places, item.project))),
    version: () =>
      cell("version", "tabular-nums" + (compact ? " flex items-center gap-1.5" : "")).children(
        versionLabel(item.version),
        result && (compact ? confirmedTick : resultNote)(h, result),
        decision && (compact ? decisionMark : decisionNote)(h, decision),
      ),
    machine: () =>
      cell("machine", "text-ink-muted").children(
        MachineCell(h, {
          key: item.item,
          id: item.source?.machine ?? null,
          name: [
            makerName(places, item),
            item.savedBy !== null &&
              item.source === null &&
              h.span.class("@machines:sr-only").children(" machine"),
          ],
          machines: icons,
        }),
      ),
    files: () => cell("files", "text-ink-muted tabular-nums").children(plural(item.files, "file")),
    size: () => cell("size", "text-ink-muted tabular-nums").children(formatBytes(item.size)),
    saved: () =>
      cell("saved", "text-ink-muted tabular-nums").children(
        saved !== null && [
          h.span.class("sr-only").children("Saved "),
          RelativeTime(h, { key: item.item, props: { at: saved } }),
        ],
      ),
  } satisfies Record<LibraryColumn, () => View.Content<M>>;

  const shown = libraryColumns.filter((column) => !hiddenColumns.includes(column));

  return OverviewRow(h, {
    id: item.item,
    href: AppRoute.LibraryItem.href({
      params: { item: item.item },
      search: openedFrom(project),
    }),
    label: item.title,
    describedBy: `kind-${item.item} ${matchId(item)}`,
    compact,
    grid: "wideName",
    identity: h.span
      .class(
        overviewCell +
          nameWidth +
          "col-span-6 flex items-center gap-3.5 max-xs:flex-col max-xs:items-start max-xs:gap-1.5",
      )
      .children(
        rowPicture(h, item, { available, compact }),
        h.span.class("min-w-0").children(
          h.span
            .class(compact ? "block @machines:flex @machines:items-baseline @machines:gap-2.5" : "")
            .children(
              h.span
                .attr("dir", "auto")
                .class(
                  "leading-snug font-semibold text-ink group-hover:text-accent-text " +
                    (compact
                      ? "block truncate text-[0.9375rem]"
                      : "line-clamp-2 text-base @machines:block @machines:truncate"),
                )
                .children(item.pinned && pinnedMark(h), foundTitle(h, item, typed)),
              h.span
                .attr("id", "kind-" + item.item)
                .class(
                  "block truncate text-[0.8125rem] leading-snug text-ink-muted " +
                    (compact ? "@machines:shrink-0" : ""),
                )
                .children(
                  compact ? kinds[item.kind].name : kindLabel(item),
                  item.filesMissing && [" · ", missingNote(h)],
                ),
              item.archived && archivedNote(h, item.archived),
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
              .children(shown.map((column) => cells[column]())),
          ],
  });
}
