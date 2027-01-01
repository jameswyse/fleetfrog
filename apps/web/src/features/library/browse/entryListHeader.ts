import { ArrowDown, ArrowUp } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { entryColumns, listRowSpacing, treeRowSpacing } from "./entryRow.ts";

import type { Html } from "effect/ui/html";

import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibrarySort } from "@fleetfrog/protocol/library/libraryItem";

import type { Shelf } from "./builtInFolders.ts";

export function entryListHeader<M>(
  h: Html.H<M>,
  {
    title,
    view,
    paths,
    shelf,
    showColumns = true,
    onSort,
  }: {
    title: string;
    view: LibraryView;
    paths: boolean;
    shelf?: Shelf;
    showColumns?: boolean;
    onSort?: (sort: LibrarySort) => M;
  },
) {
  const { descending } = view.sort;
  const sortedBy = view.sort.by === "files" ? "saved" : view.sort.by;
  const sortName = { title: "name", saved: paths ? "date" : "updated", size: "size" }[sortedBy];
  const direction = descending ? "descending" : "ascending";

  const label = (text: string, by?: LibrarySort["by"]) => {
    const active = by === sortedBy;

    return onSort && by
      ? h.button
          .attrs({
            type: "button",
            "aria-label": active ? `${text}, sorted ${direction}` : `Sort by ${text}`,
          })
          .class("inline-flex min-h-9 min-w-0 items-center gap-1 text-start hover:text-ink")
          .on("click", onSort({ by, descending: active ? !descending : by !== "title" }))
          .children(
            h.span.class("truncate").children(text),
            active && Icon(h, descending ? ArrowDown : ArrowUp, "size-3.5"),
          )
      : text;
  };

  return h.div
    .class(
      "flex min-h-9 min-w-0 items-center border-b border-line bg-surface-raised/50 pe-11 text-[0.8125rem] font-semibold text-ink-muted",
      paths ? listRowSpacing : treeRowSpacing,
    )
    .children(
      h.h2.class("min-w-0 flex-1 truncate").children(label(title, "title")),
      showColumns &&
        entryColumns(view, paths, shelf).map(({ column, label: text, width }) =>
          h.div
            .key(column)
            .class("hidden min-w-0 truncate", width)
            .children(label(text, column === "saved" || column === "size" ? column : undefined)),
        ),
      onSort &&
        h.span
          .attr("role", "status")
          .class("sr-only")
          .children(`Sorted by ${sortName}, ${direction}`),
    );
}
