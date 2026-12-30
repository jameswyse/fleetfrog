import { RenameFolder } from "../folders/RenameFolder.ts";
import { cardGrid, libraryCard } from "../libraryCard.ts";
import { dropPlace } from "../libraryDrag.ts";
import { libraryRow } from "../libraryRow.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";

import type { RowMenu } from "../../overview/OverviewTable.ts";
import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { expectedSections, ItemSection } from "./libraryGroups.ts";

interface SectionFrame {
  readonly id: string;
  readonly heading: "h3" | "h4";
  readonly smallTiles: boolean;
  readonly grid: boolean;
}

interface FramedSection<M, R> {
  readonly key: string;
  readonly title: string | null;
  readonly rename?: View.Content<M, R>;
  readonly dropAttributes?: ReturnType<typeof dropPlace>;
  readonly items: View.Children<M, never>;
}

interface SectionOptions<M> extends Omit<SectionFrame, "grid" | "smallTiles"> {
  readonly places: SessionPlaces;
  readonly icons: ReadonlyArray<PicturedMachine>;
  readonly view: LibraryView;
  readonly simple: boolean;
  readonly available: boolean;
  readonly project: typeof ProjectId.Type | null;
  readonly typed: string;
  readonly menu: Pick<RowMenu<M>, "area" | "drag">;
  readonly owner: string;
  readonly renamed?: (folder: string, name: string) => M;
  readonly folderOf: string | null | undefined;
}

const sectionGrid =
  "grid gap-x-4 gap-y-5 grid-cols-[repeat(var(--columns),minmax(0,1fr))] [--columns:1] @min-[34rem]:[--columns:2] @min-[50.5rem]:[--columns:3] @min-[67rem]:[--columns:4] @min-[83.5rem]:[--columns:5] @min-[100rem]:[--columns:6]";

const label = "text-[0.8125rem] font-semibold text-ink-muted";

function sectionsFrame<M, R = never>(
  h: Html.H<M>,
  sections: ReadonlyArray<FramedSection<M, R>>,
  { id, heading, grid, smallTiles }: SectionFrame,
) {
  const besideEachOther = grid && sections.some(({ title }) => title !== null);

  const tiles = smallTiles
    ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-3"
    : cardGrid;

  const listed = sections.map(({ key, title, rename, items, dropAttributes = {} }, index) => {
    const titleId = `${id}-${index}`;

    return h.div
      .key(key)
      .attrs(dropAttributes)
      .style(besideEachOther ? { "--items": String(items.length) } : {})
      .class(
        "data-drop:rounded-md data-drop:outline-2 data-drop:outline-accent",
        besideEachOther
          ? "grid auto-rows-max grid-cols-subgrid gap-y-2.5 [grid-column:span_min(var(--items),var(--columns))]"
          : grid
            ? ""
            : "border-line not-first:border-t",
      )
      .children(
        title !== null &&
          h.div
            .key("title")
            .class(
              "flex items-center gap-1 " +
                (grid
                  ? "min-h-7 col-span-full pointer-coarse:min-h-10"
                  : " border-b border-line bg-canvas/60 px-4 py-1.5 max-md:has-[button]:py-0 max-xs:px-2 @min-[68rem]:px-6"),
            )
            .children(
              h[heading]
                .attrs({ id: titleId, dir: "auto" })
                .class(label + " min-w-0 wrap-anywhere")
                .children(title),
              rename,
            ),
        h.ul
          .key("items")
          .attrs(title === null ? { "aria-label": "Items" } : { "aria-labelledby": titleId })
          .class(
            besideEachOther ? "col-span-full grid grid-cols-subgrid gap-y-4" : grid ? tiles : "",
          )
          .children(items),
      );
  });

  return besideEachOther
    ? h.div
        .key("sections")
        .class(
          smallTiles
            ? "grid gap-3 grid-cols-[repeat(var(--columns),minmax(0,1fr))] [--columns:1] @min-[23rem]:[--columns:2] @min-[34rem]:[--columns:3] @min-[45rem]:[--columns:4] @min-[56rem]:[--columns:5] @min-[67rem]:[--columns:6] @min-[78rem]:[--columns:7] @min-[89rem]:[--columns:8]"
            : sectionGrid,
        )
        .children(listed)
    : listed;
}

export function itemSections<M>(
  h: Html.H<M>,
  sections: ReadonlyArray<ItemSection>,
  { id, heading, folderOf, ...options }: SectionOptions<M>,
) {
  const grid = options.view.layout === "grid";

  return sectionsFrame(
    h,
    sections.map(({ key, title, folder, items }) => ({
      key,
      title,
      ...(folder &&
        folderOf && {
          rename: RenameFolder(h, {
            key: JSON.stringify([folderOf, folder]),
            props: { owner: options.owner, project: folderOf, folder, compact: true },
            ...(options.renamed && {
              onEmit: { Renamed: ({ name }) => options.renamed?.(folder, name) },
            }),
          }),
        }),
      ...(folder !== undefined && {
        dropAttributes: dropPlace(
          { shownIn: "list", folder, ...(folderOf !== undefined && { project: folderOf }) },
          options.menu.drag ?? null,
        ),
      }),
      items:
        items.length === 0 && folder !== undefined
          ? [
              h.li
                .key("drop")
                .class(
                  "p-4 text-sm text-ink-muted " +
                    (grid ? "rounded-xl border border-dashed border-line" : "@min-[68rem]:px-6"),
                )
                .children("Drop here"),
            ]
          : items.map((item) =>
              grid ? libraryCard(h, item, options) : libraryRow(h, item, options),
            ),
    })),
    { id, heading, grid, smallTiles: options.view.smallTiles },
  );
}

export function waitingItems<M>(
  h: Html.H<M>,
  sections: ReturnType<typeof expectedSections>,
  {
    id,
    heading,
    simple,
    view: { layout, compact, smallTiles },
  }: Pick<SectionOptions<M>, "id" | "heading" | "simple"> & {
    readonly view: Pick<LibraryView, "layout" | "compact" | "smallTiles">;
  },
) {
  const grid = layout === "grid";

  const rowHeight = simple ? "h-14" : compact ? "h-11" : "h-17";

  const placeholder = (index: number) =>
    grid
      ? h.li
          .key(String(index))
          .class("overflow-hidden rounded-xl border border-line")
          .children(h.div.class("aspect-5/3 bg-canvas"), h.div.class("h-17"))
      : h.li.key(String(index)).class("border-line not-first:border-t " + rowHeight);

  return h.div
    .key("waiting")
    .attr("aria-hidden", "true")
    .children(
      sectionsFrame(
        h,
        sections.map(({ key, title, count }) => ({
          key,
          title,
          items: Array.from({ length: count }, (_, index) => placeholder(index)),
        })),
        { id, heading, grid, smallTiles },
      ),
    );
}
