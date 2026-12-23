import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";

import { machineName, sessionTitle } from "../sessions/sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { RecordSource } from "@fleetfrog/protocol/projects";

export const recorderName = (client: string | null) =>
  client === null ? "You" : `Client ${client.slice(0, 8)}`;

interface Origin {
  readonly source: RecordSource | null;
  readonly client: string | null;
  readonly machines: ReadonlyMap<string, string>;
}

export function recordOrigin<M>(h: Html.H<M>, { source, client, machines }: Origin) {
  return source
    ? [
        h.a
          .attr("href", AppRoute.Session.href({ params: { session: source.session } }))
          .class(
            "block max-w-full truncate leading-6 text-accent-text hover:underline sm:max-w-[32ch]",
          )
          .children(sessionTitle(source)),
        h.span.children(
          `${agentNames[source.tool]} on ${machineName({ machines }, source.machine)}`,
        ),
      ]
    : [h.span.children(recorderName(client)), "No session linked"];
}
