import { cardGrid, libraryCard } from "../libraryCard.ts";
import { libraryRow } from "../libraryRow.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";

import type { SessionPlaces } from "../../sessions/sessionsView.ts";
import type { expectedSections, ItemSection } from "./libraryGroups.ts";

interface SectionFrame {
  readonly id: string;
  readonly heading: "h3" | "h4";
  readonly grid: boolean;
}

interface FramedSection<M> {
  readonly key: string;
  readonly title: string | null;
  readonly items: View.Children<M, never>;
}

interface SectionOptions extends Omit<SectionFrame, "grid"> {
  readonly places: SessionPlaces;
  readonly icons: ReadonlyArray<PicturedMachine>;
  readonly view: LibraryView;
  readonly available: boolean;
  readonly project: typeof ProjectId.Type | null;
  readonly typed: string;
}

const sectionGrid =
  "grid gap-x-4 gap-y-5 grid-cols-[repeat(var(--columns),minmax(0,1fr))] [--columns:1] @min-[34rem]:[--columns:2] @min-[50.5rem]:[--columns:3] @min-[67rem]:[--columns:4] @min-[83.5rem]:[--columns:5] @min-[100rem]:[--columns:6]";

const label = "text-[0.8125rem] font-semibold text-ink-muted";

function sectionsFrame<M>(
  h: Html.H<M>,
  sections: ReadonlyArray<FramedSection<M>>,
  { id, heading, grid }: SectionFrame,
) {
  const besideEachOther = grid && sections.some(({ title }) => title !== null);

  const listed = sections.map(({ key, title, items }, index) => {
    const titleId = `${id}-${index}`;

    return h.div
      .key(key)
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
          .children(items),
      );
  });

  return besideEachOther ? h.div.key("sections").class(sectionGrid).children(listed) : listed;
}

export function itemSections<M>(
  h: Html.H<M>,
  sections: ReadonlyArray<ItemSection>,
  { id, heading, ...options }: SectionOptions,
) {
  const grid = options.view.layout === "grid";

  return sectionsFrame(
    h,
    sections.map(({ key, title, items }) => ({
      key,
      title,
      items: items.map((item) =>
        grid ? libraryCard(h, item, options) : libraryRow(h, item, options),
      ),
    })),
    { id, heading, grid },
  );
}

const waitingRows = { compact: "h-11", regular: "h-17" };

export function waitingItems<M>(
  h: Html.H<M>,
  sections: ReturnType<typeof expectedSections>,
  {
    id,
    heading,
    view: { layout, compact },
  }: Pick<SectionOptions, "id" | "heading"> & {
    readonly view: Pick<LibraryView, "layout" | "compact">;
  },
) {
  const grid = layout === "grid";

  const placeholder = (index: number) =>
    grid
      ? h.li
          .key(String(index))
          .class("overflow-hidden rounded-xl border border-line")
          .children(h.div.class("aspect-5/3 bg-canvas"), h.div.class("h-17"))
      : h.li
          .key(String(index))
          .class("border-line not-first:border-t " + waitingRows[compact ? "compact" : "regular"]);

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
        { id, heading, grid },
      ),
    );
}
