import { cardGrid, libraryCard } from "../libraryCard.ts";
import { libraryRow } from "../libraryRow.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";

import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { ItemSection } from "./libraryGroups.ts";

interface SectionOptions {
  readonly id: string;
  readonly heading: "h3" | "h4";
  readonly places: SessionPlaces;
  readonly view: LibraryView;
  readonly available: boolean;
  readonly project: typeof ProjectId.Type | null;
  readonly typed: string;
}

const sectionGrid =
  "grid gap-x-4 gap-y-5 grid-cols-[repeat(var(--columns),minmax(0,1fr))] [--columns:1] @min-[34rem]:[--columns:2] @min-[50.5rem]:[--columns:3] @min-[67rem]:[--columns:4] @min-[83.5rem]:[--columns:5] @min-[100rem]:[--columns:6]";

const label = "text-[0.8125rem] font-semibold text-ink-muted";

export function itemSections<M>(
  h: Html.H<M>,
  sections: ReadonlyArray<ItemSection>,
  { id, heading, ...options }: SectionOptions,
) {
  const grid = options.view.layout === "grid";
  const besideEachOther = grid && sections.some(({ title }) => title !== null);

  const listed = sections.map(({ title, items }, index) => {
    const titleId = `${id}-${index}`;

    return h.div
      .key(title ?? "items")
      .style(besideEachOther ? { "--items": String(items.length) } : {})
      .class(
        besideEachOther
          ? "grid auto-rows-max grid-cols-subgrid gap-y-2.5 [grid-column:span_min(var(--items),var(--columns))]"
          : grid
            ? ""
            : "border-line not-first:border-t",
      )
      .children(
        title !== null &&
          h[heading]
            .key("title")
            .attrs({ id: titleId, dir: "auto" })
            .class(
              label +
                (grid
                  ? " col-span-full"
                  : " border-b border-line bg-canvas/60 px-4 py-1.5 @min-[68rem]:px-6"),
            )
            .children(title),
        h.ul
          .key("items")
          .attrs(title === null ? { "aria-label": "Items" } : { "aria-labelledby": titleId })
          .class(
            besideEachOther ? "col-span-full grid grid-cols-subgrid gap-y-4" : grid ? cardGrid : "",
          )
          .children(
            items.map((item) =>
              grid ? libraryCard(h, item, options) : libraryRow(h, item, options),
            ),
          ),
      );
  });

  return besideEachOther ? h.div.key("sections").class(sectionGrid).children(listed) : listed;
}

const waitingRows = { compact: "h-11", regular: "h-17" };

export function waitingItems<M>(
  h: Html.H<M>,
  count: number,
  { layout, compact }: Pick<LibraryView, "layout" | "compact">,
) {
  const placeholders = Array.from({ length: count }, (_, index) =>
    layout === "grid"
      ? h.div
          .key(String(index))
          .class("overflow-hidden rounded-xl border border-line")
          .children(h.div.class("aspect-5/3 bg-canvas"), h.div.class("h-17"))
      : h.div
          .key(String(index))
          .class("border-line not-first:border-t " + waitingRows[compact ? "compact" : "regular"]),
  );

  return h.div
    .key("waiting")
    .attr("aria-hidden", "true")
    .class(layout === "grid" ? cardGrid : "")
    .children(placeholders);
}
