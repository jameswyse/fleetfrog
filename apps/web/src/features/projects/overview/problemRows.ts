import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";

import { withInlineCode } from "../../markdown/withInlineCode.ts";
import { instant } from "../../sessions/sessionsView.ts";
import { emptyRow, panelRows, rowDetails, rowLink } from "./overviewPanel.ts";

import type { Html } from "effect/ui/html";

import type { ProjectProblem } from "@fleetfrog/protocol/projects";

const shown = 3;

export function problemRows<M>(
  h: Html.H<M>,
  {
    projectId,
    problems,
  }: { readonly projectId: string; readonly problems: ReadonlyArray<ProjectProblem> },
) {
  const open = problems.filter(({ status }) => status === "open");

  return open.length === 0
    ? emptyRow(h, "No open problems.")
    : panelRows(h, {
        items: open,
        most: shown,
        draw: ({ problemId, title, reports, cameBack, reportedAt }, rowClass) =>
          h.li
            .key(problemId)
            .class(rowClass + "px-4 py-3")
            .children(
              h.a
                .attr(
                  "href",
                  AppRoute.Project.href({
                    params: { projectId },
                    search: { tab: "problems", problem: problemId },
                  }),
                )
                .class(rowLink)
                .children(
                  h.span
                    .attr("dir", "auto")
                    .class("line-clamp-2 font-semibold")
                    .children(withInlineCode(h, title)),
                ),
              rowDetails(h, {
                id: problemId,
                at: instant(reportedAt),
                details: [
                  h.span.class("tabular-nums").children(plural(reports, "report")),
                  cameBack && h.span.class("text-changes").children("Came back after a fix"),
                ],
              }),
            ),
      });
}
