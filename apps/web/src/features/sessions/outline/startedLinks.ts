import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";

import { startedCount } from "../sessionRow.ts";
import { sessionTitle } from "../sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { OpenedFrom } from "../../projects/openedFrom.ts";
import type { StartedSession } from "./promptDays.ts";

export function startedLinks<M>(
  h: Html.H<M>,
  sessions: ReadonlyArray<StartedSession>,
  { search }: { readonly search: OpenedFrom & { readonly view?: "timeline" } },
) {
  return sessions.map((item) => {
    const { session, tool, started } = item;

    return h.li.key(session).children(
      h.a
        .attr("href", AppRoute.Session.href({ params: { session }, search }))
        .class("group/started block rounded-md px-2 py-1.5 hover:bg-ink/5")
        .children(
          h.span
            .attr("dir", "auto")
            .class("line-clamp-2 text-accent-text group-hover/started:underline")
            .children(sessionTitle(item)),
          " ",
          h.span
            .class("block text-xs leading-4 text-ink-muted tabular-nums")
            .children(
              agentNames[tool],
              started > 0 && h.span.class("ps-2").children(startedCount(started)),
            ),
        ),
    );
  });
}
