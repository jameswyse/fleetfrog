import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon } from "#/ui/Icon.ts";

import { CellContent, problemTones, problemWords } from "../repositories/CellContent.ts";
import { cellFor } from "../repositories/cellSummary.ts";

import type { Html } from "effect/ui/html";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

export function MachineRepositories<M>(
  h: Html.H<M>,
  { fleet, machine }: { readonly fleet: Fleet; readonly machine: Machine },
) {
  const rows = fleet.repositories
    .flatMap((repository) => {
      const cell = cellFor(repository, machine.id);

      return cell === null ? [] : [{ repository, cell }];
    })
    .toSorted(
      (left, right) =>
        Number(left.cell.problem === null) - Number(right.cell.problem === null) ||
        left.repository.label.localeCompare(right.repository.label),
    );

  if (rows.length === 0) {
    return h.div
      .class(
        "flex flex-col items-center gap-2 rounded-xl border border-line bg-surface px-4 py-12 text-center",
      )
      .children(
        h.p
          .class("text-ink-muted")
          .children(
            machine.lastDiscoveryAt === null
              ? "This machine hasn't been searched for repositories yet."
              : "No repositories found in the configured folders.",
          ),
        h.a
          .attr(
            "href",
            AppRoute.Machine.href({
              params: { machineId: machine.id },
              search: { tab: "settings" },
            }),
          )
          .class("font-medium text-accent-text hover:underline")
          .children("Choose repository folders"),
      );
  }

  return h.div.class("space-y-2").children(
    h.div
      .class("flex min-h-8 items-center")
      .children(forwardLink(h, AppRoute.Repositories.href(), "Open Repos")),
    h.ul
      .class("divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface")
      .children(
        rows.map(({ repository, cell }) =>
          h.li.key(repository.key).children(
            h.a
              .attr(
                "href",
                AppRoute.Repositories.href({
                  search: { repo: repository.key, machine: machine.id },
                }),
              )
              .class(
                "grid items-center gap-x-6 gap-y-1 px-4 py-2.5 hover:bg-surface-raised focus-visible:-outline-offset-2 @min-[40rem]:grid-cols-2",
              )
              .children(
                h.span
                  .class("flex min-w-0 items-center gap-3")
                  .children(
                    HostIcon(h, gitHost(repository.identity)),
                    h.span
                      .class("min-w-0")
                      .children(
                        h.span.class("block truncate font-semibold").children(repository.label),
                        h.span
                          .class(
                            "block font-mono text-xs wrap-anywhere text-ink-muted @min-[40rem]:truncate",
                          )
                          .children(cell.primary.checkout.path),
                      ),
                  ),
                h.span.class("min-w-0 max-[40rem]:ps-7").children(
                  CellContent(h, { cell, activity: null, align: "Start" }),
                  cell.problem !== null &&
                    h.span
                      .attr("aria-hidden", "true")
                      .class("mt-0.5 block text-xs font-medium " + problemTones[cell.problem])
                      .children(problemWords[cell.problem]),
                ),
              ),
          ),
        ),
      ),
  );
}
