import { AppRoute } from "#/app/routes.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

import { providerMarks } from "../../sessions/otherProviders.ts";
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
    icons,
  }: {
    readonly projectId: typeof ProjectId.Type;
    readonly sessions: ReadonlyArray<ListedSession>;
    readonly machines: ReadonlyMap<string, string>;
    readonly icons: ReadonlyArray<PicturedMachine>;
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
            .class(rowClass + "flex items-center gap-2 px-4 py-2.5 max-xs:block")
            .children(
              providerMarks(h, item, { id: `providers-${session}` }),
              h.div.class("min-w-0 flex-1").children(
                h.a
                  .attrs({
                    href: AppRoute.Session.href({
                      params: { session },
                      search: { project: projectId },
                    }),
                    "aria-describedby": `providers-${session}`,
                  })
                  .class(rowLink)
                  .children(
                    h.span
                      .attr("dir", "auto")
                      .class(
                        "line-clamp-2 font-semibold max-xs:line-clamp-4 max-xs:wrap-break-word @min-[34rem]:block @min-[34rem]:truncate",
                      )
                      .children(sessionTitle(item)),
                  ),
                rowDetails(h, {
                  id: conversation,
                  at: instant(activeAt),
                  details: [
                    MachineLabel(h, {
                      key: session,
                      id: machine,
                      name: machineName({ machines }, machine),
                      machines: icons,
                    }),
                    started > 0 && h.span.class("tabular-nums").children(startedCount(started)),
                  ],
                }),
              ),
            );
        },
      });
}
