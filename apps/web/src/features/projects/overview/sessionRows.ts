import { AppRoute } from "#/app/routes.ts";

import { providersOn } from "../../sessions/otherProviders.ts";
import { startedCount } from "../../sessions/sessionRow.ts";
import { instant, machineName, sessionTitle } from "../../sessions/sessionsView.ts";
import { emptyRow, panelRows, rowDetails, rowLink } from "./overviewPanel.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession, ProjectId } from "@fleetfrog/protocol/domain/history";

const shown = 4;

export function sessionRows<M>(
  h: Html.H<M>,
  {
    projectId,
    sessions,
    machines,
  }: {
    readonly projectId: typeof ProjectId.Type;
    readonly sessions: ReadonlyArray<ListedSession>;
    readonly machines: ReadonlyMap<string, string>;
  },
) {
  return sessions.length === 0
    ? emptyRow(h, "No sessions yet. Start one in a linked repository or folder.")
    : panelRows(h, {
        items: sessions,
        most: shown,
        draw: (item, rowClass) => {
          const { session, conversation, machine, started, activeAt } = item;

          return h.li
            .key(conversation)
            .class(rowClass + "px-4 py-2.5")
            .children(
              h.a
                .attr(
                  "href",
                  AppRoute.Session.href({ params: { session }, search: { project: projectId } }),
                )
                .class(rowLink)
                .children(
                  h.span
                    .attr("dir", "auto")
                    .class("line-clamp-2 font-semibold @min-[34rem]:line-clamp-1")
                    .children(sessionTitle(item)),
                ),
              rowDetails(h, {
                id: conversation,
                at: instant(activeAt),
                details: [
                  h.span.children(
                    providersOn(h, item, { machine: machineName({ machines }, machine) }),
                  ),
                  started > 0 && h.span.class("tabular-nums").children(startedCount(started)),
                ],
              }),
            );
        },
      });
}
