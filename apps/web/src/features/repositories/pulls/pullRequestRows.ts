import { AppRoute } from "#/app/routes.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { overviewCell, overviewRow } from "../../overview/OverviewTable.ts";
import { localWorkFocus } from "../local/localWorkFocus.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { PullRequestPage } from "@fleetfrog/protocol/dashboard/pullRequests";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const sections = { review: "Your review", opened: "Opened by you", other: "Other pull requests" };

function checkLabel(state: string | null) {
  switch (state ?? "") {
    case "SUCCESS":
      return "Checks passed";
    case "FAILURE":
    case "ERROR":
      return "Checks failed";
    case "EXPECTED":
    case "PENDING":
      return "Checks pending";
    default:
      return "Checks unknown";
  }
}

export function pullRequestRows<M, R>(
  h: Html.H<M>,
  page: PullRequestPage,
  machines: readonly Machine[],
  density: "compact" | "regular",
  readings: View.Content<M, R> | null | false,
) {
  return h.ul
    .attr("aria-label", "Pull requests")
    .onMount(localWorkFocus())
    .class(
      "@container divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface",
    )
    .children(
      page.rows.map((row, index) => {
        const id = `${row.repository}#${row.number}`;
        const first = page.rows[index - 1]?.section !== row.section;

        return h.li.key(id).children(
          first &&
            h.div
              .class(
                "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 bg-surface-raised px-4 py-2 text-sm text-ink-muted",
              )
              .children(
                h.h2
                  .class("font-medium")
                  .children(page.identified ? sections[row.section] : "Open pull requests"),
                index === 0 && readings,
              ),
          h.div.class(overviewRow(density, "even") + " wrap-anywhere hover:bg-fill-hover").children(
            h.a
              .attrs({ href: row.url, target: "_blank", rel: "noreferrer" })
              .class(overviewCell + "col-span-6 block hover:underline")
              .children(
                h.span
                  .class("block font-medium")
                  .children(
                    row.title,
                    row.draft && h.span.class("ms-1 text-ink-muted").children(" Draft"),
                  ),
                h.span
                  .class("block text-[0.8125rem] text-ink-muted")
                  .children(
                    row.label,
                    " #",
                    String(row.number),
                    row.section !== "opened" &&
                      " · " + (row.author ? "@" + row.author : "Author unknown"),
                  ),
                h.span.class("sr-only").children(" on GitHub"),
              ),
            h.div
              .class(overviewCell + "col-span-6")
              .children(
                h.span
                  .class(
                    row.checks === "SUCCESS"
                      ? "text-clean"
                      : row.checks === "FAILURE" || row.checks === "ERROR"
                        ? "text-danger"
                        : "text-ink-muted",
                  )
                  .children(checkLabel(row.checks)),
                row.stale &&
                  h.span
                    .class("block text-[0.8125rem] text-ink-muted")
                    .children("Read ", RelativeTime(h, { key: id, props: { at: row.readAt } })),
              ),
            h.div.class(overviewCell + "col-span-6").children(
              row.copies.length
                ? row.copies.map((copy) => {
                    const key = JSON.stringify([id, copy.machine, copy.path]);

                    const target = copy.awaitingScan
                      ? h.span.key(key).attr("title", copy.path).class("block min-h-7 py-1")
                      : h.a
                          .key(key)
                          .attrs({
                            href: AppRoute.RepositoryGrid.href({
                              search: {
                                repo: copy.repository,
                                machine: copy.machine,
                                path: copy.path,
                              },
                            }),
                            title: copy.path,
                          })
                          .class("block min-h-7 py-1 text-accent hover:underline");

                    return target.children(
                      h.span
                        .attr("data-work-row", key)
                        .children(
                          MachineLabel(h, { key, id: copy.machine, machines, name: copy.name }),
                          copy.parked && " · Parked",
                          copy.awaitingScan && " · Awaiting scan",
                          !copy.online && " · Offline",
                        ),
                      copy.matches === false &&
                        h.span
                          .class("block text-changes")
                          .children("Local commit differs from GitHub"),
                      copy.parked === null &&
                        h.span
                          .class("block text-changes")
                          .children("Worktree unavailable · Branch location unknown"),
                      copy.parked !== null &&
                        !copy.unavailable &&
                        copy.matches === null &&
                        h.span
                          .class("block text-ink-muted")
                          .children(
                            copy.branchVerified ? "Commit not compared" : "Branch match unverified",
                          ),
                      (!copy.online || copy.unavailable) &&
                        h.span
                          .class(copy.unavailable ? "block text-changes" : "block text-ink-muted")
                          .children(
                            copy.unavailable ? "Unavailable · Last read " : "Scanned ",
                            RelativeTime(h, { key, props: { at: copy.scannedAt } }),
                          ),
                    );
                  })
                : h.span.class("text-ink-muted").children("No local branch found"),
            ),
          ),
        );
      }),
    );
}
