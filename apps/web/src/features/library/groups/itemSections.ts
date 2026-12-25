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

const label = "text-[0.8125rem] font-semibold text-ink-muted";

export function itemSections<M>(
  h: Html.H<M>,
  sections: ReadonlyArray<ItemSection>,
  { id, heading, ...options }: SectionOptions,
) {
  const grid = options.view.layout === "grid";

  return sections.map(({ title, items }, index) => {
    const titleId = `${id}-${index}`;

    return h.div
      .key(title ?? "items")
      .class(grid ? "space-y-2.5" : "border-line not-first:border-t")
      .children(
        title !== null &&
          h[heading]
            .key("title")
            .attrs({ id: titleId, dir: "auto" })
            .class(
              label +
                (grid ? "" : " border-b border-line bg-canvas/60 px-4 py-1.5 @min-[68rem]:px-6"),
            )
            .children(title),
        h.ul
          .key("items")
          .attrs(title === null ? { "aria-label": "Items" } : { "aria-labelledby": titleId })
          .class(grid ? cardGrid : "")
          .children(
            items.map((item) =>
              grid ? libraryCard(h, item, options) : libraryRow(h, item, options),
            ),
          ),
      );
  });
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
