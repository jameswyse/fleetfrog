import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { sectionBody } from "#/ui/sectionBand.ts";

import { CellState } from "../../repositories/CellContent.ts";
import { machineName } from "../repositories/machineName.ts";
import { repositoryHref } from "../repositories/repositoryHref.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryCopies } from "../projectRepositories.ts";

const mostRows = 4;

const row = "flex items-center gap-3 px-4 focus-visible:-outline-offset-2 " + rowHighlight;

export function repositoryCopies<M>(
  h: Html.H<M>,
  options: {
    readonly projectId: string;
    readonly repository: RepositoryCopies;
    readonly machines: ReadonlyArray<Machine>;
  },
) {
  const { projectId, machines } = options;
  const { key, title, cells } = options.repository;

  const copies = machines.flatMap((machine) => {
    const cell = cells.get(machine.id);

    return cell === undefined ? [] : [{ machine, cell }];
  });

  const shown = copies.slice(0, mostRows);

  return h.div
    .class(`${sectionBody} flex flex-col ${shown.length < mostRows ? "" : "flex-1"}`)
    .children(
      h.a
        .attr("href", repositoryHref(projectId, { key }))
        .class(row + "min-h-10 font-semibold")
        .children(h.span.class("truncate").attr("title", title).children(title)),
      h.ul.class("flex flex-1 flex-col border-t border-line").children(
        shown.map(({ machine, cell }) =>
          h.li
            .key(machine.id)
            .class("flex " + (shown.length < mostRows ? "" : "grow"))
            .children(
              h.a
                .attr("href", repositoryHref(projectId, { key, machine: machine.id }))
                .class(row + "min-h-11 min-w-0 flex-1 py-2 max-xs:flex-wrap")
                .children(
                  machineName(h, {
                    key: machine.id,
                    machine,
                    className: "line-clamp-2 wrap-break-word",
                  }),
                  h.span
                    .class(
                      "ms-auto flex min-w-0 items-baseline gap-2.5 max-xs:w-full max-xs:flex-wrap",
                    )
                    .children(
                      h.span
                        .class("min-w-0 truncate font-mono text-[0.8125rem] text-ink-muted")
                        .attr("title", cell.branch ?? undefined)
                        .children(cell.branch ?? "Unreadable"),
                      h.span
                        .class(
                          "flex shrink-0 items-baseline gap-1.5 text-[0.8125rem] font-medium tabular-nums",
                        )
                        .children(CellState(h, cell)),
                    ),
                ),
            ),
        ),
      ),
      shown.length < copies.length &&
        h.a
          .attr("href", repositoryHref(projectId, { key }))
          .class(
            "flex min-h-10 items-center gap-1 border-t border-line px-4 text-[0.8125rem] font-medium text-accent-text hover:bg-surface-raised focus-visible:-outline-offset-2",
          )
          .children(
            `All ${copies.length} machines`,
            Icon(h, ChevronRight, "size-3.75 rtl:-scale-x-100"),
          ),
    );
}
