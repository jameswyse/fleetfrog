import { ChevronRight, CircleDashed } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { CellState } from "../../repositories/CellContent.ts";
import { attentionFirst } from "../projectRepositories.ts";
import { repositoryHref } from "../repositories/repositoryHref.ts";
import { repositoryCopies } from "./repositoryCopies.ts";

import type { Html } from "effect/ui/html";

import type { ProjectRepositories } from "../projectRepositories.ts";

const mostRows = 4;

export function repositoryTable<M>(
  h: Html.H<M>,
  { projectId, machines, repositories }: ProjectRepositories & { readonly projectId: string },
) {
  const [only] = repositories;

  if (only !== undefined && repositories.length === 1 && only.cells.size > 0) {
    return repositoryCopies(h, { projectId, machines, repository: only });
  }

  const rows = attentionFirst(repositories).slice(0, mostRows);

  return h.div
    .class(`@container ${sectionBody} flex flex-col ${rows.length < mostRows ? "" : "flex-1"}`)
    .children(
      h.div.class("relative flex grow flex-col overflow-x-auto").children(
        h.table
          .class(
            "w-full border-collapse @max-[30rem]:block @min-[30rem]:table-fixed" +
              (rows.length < mostRows ? "" : " grow"),
          )
          .children(
            h.thead.class("border-b border-line @max-[30rem]:sr-only").children(
              h.tr.children(
                h.th
                  .attr("scope", "col")
                  .class("w-36 px-4 py-2 text-start text-[0.8125rem] font-medium text-ink-muted")
                  .children("Repo"),
                machines.map((machine) =>
                  h.th
                    .key(machine.id)
                    .attr("scope", "col")
                    .class(
                      "w-17 border-line px-1 py-2 text-center text-xs leading-tight font-medium text-ink-muted nth-2:border-s",
                    )
                    .children(
                      h.span
                        .attr("title", machineLabel(machine))
                        .children(MachineLabel(h, { key: machine.id, machine, layout: "heading" })),
                    ),
                ),
              ),
            ),
            h.tbody.class("@max-[30rem]:block").children(
              rows.map(({ key, title, cells }) =>
                h.tr
                  .key(key)
                  .class(
                    "@max-[30rem]:flex @max-[30rem]:flex-wrap @max-[30rem]:gap-x-1 @max-[30rem]:px-2 @max-[30rem]:py-2 " +
                      rowHighlight,
                  )
                  .children(
                    h.th
                      .attr("scope", "row")
                      .class(
                        "max-w-0 truncate px-4 text-start font-semibold @max-[30rem]:w-full @max-[30rem]:max-w-none @max-[30rem]:px-2",
                      )
                      .attr("title", title)
                      .children(title),
                    machines.map((machine) => {
                      const cell = cells.get(machine.id);
                      const place = h.td.key(machine.id);

                      return cell === undefined
                        ? place
                            .class("border-line text-center nth-2:border-s @max-[30rem]:hidden")
                            .children(
                              Icon(h, CircleDashed, "inline size-4 text-ink-muted/40"),
                              h.span.class("sr-only").children(`Not on ${machineLabel(machine)}`),
                            )
                        : place.class("border-line p-0 @min-[30rem]:nth-2:border-s").children(
                            h.a
                              .attr("href", repositoryHref(projectId, { key, machine: machine.id }))
                              .class(
                                "flex min-h-10 flex-wrap items-center gap-x-1.5 rounded-md px-1 text-[0.8125rem] leading-tight whitespace-nowrap font-medium tabular-nums hover:bg-surface-raised focus-visible:-outline-offset-2 @max-[30rem]:min-h-8 @max-[30rem]:px-2 @min-[30rem]:content-center @min-[30rem]:justify-center @min-[30rem]:rounded-none",
                              )
                              .children(
                                h.span
                                  .class("font-normal text-ink-muted @min-[30rem]:sr-only")
                                  .children(MachineLabel(h, { key: key + machine.id, machine })),
                                CellState(h, cell),
                              ),
                          );
                    }),
                  ),
              ),
            ),
          ),
      ),
      rows.length < repositories.length &&
        h.a
          .attr(
            "href",
            AppRoute.Project.href({ params: { projectId }, search: { tab: "repositories" } }),
          )
          .class(
            "flex min-h-10 items-center gap-1 border-t border-line px-4 text-[0.8125rem] font-medium text-accent-text hover:bg-surface-raised focus-visible:-outline-offset-2",
          )
          .children(
            `All ${repositories.length} repos`,
            Icon(h, ChevronRight, "size-3.75 rtl:-scale-x-100"),
          ),
    );
}
