import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";

import { numbered } from "../sessions/eventPlace.ts";
import { machineName, sessionTitle } from "../sessions/sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId, SessionSource } from "@fleetfrog/protocol/domain/history";

import type { ClientNames } from "./clientNames.ts";

export const recorderName = (client: string, clients: ClientNames) =>
  clients.get(client) ?? `Client ${client.slice(0, 8)}`;

export interface RecorderNames {
  readonly clients: ClientNames;
  readonly machines: ReadonlyMap<string, string>;
}

interface Recorder {
  readonly source: SessionSource | null;
  readonly client: string | null;
}

const agentOnMachine = (
  { tool, machine }: SessionSource,
  { machines }: Pick<RecorderNames, "machines">,
) => `${agentNames[tool]} on ${machineName({ machines }, machine)}`;

export function describeRecorder({ source, client }: Recorder, names: RecorderNames) {
  if (client === null) {
    return "You";
  }

  return source === null ? recorderName(client, names.clients) : agentOnMachine(source, names);
}

export function recordOrigin<M>(
  h: Html.H<M>,
  {
    source,
    client,
    clients,
    machines,
    project,
  }: Recorder & RecorderNames & { readonly project: typeof ProjectId.Type },
) {
  return source
    ? [
        h.a
          .attr(
            "href",
            AppRoute.Session.href({
              params: { session: source.session },
              search: { project, at: source.from, ...numbered(source.numbering) },
            }),
          )
          .class(
            "block max-w-full truncate leading-6 text-accent-text hover:underline sm:max-w-[32ch]",
          )
          .children(sessionTitle(source)),
        h.span.children(client === null ? "You" : agentOnMachine(source, { machines })),
      ]
    : client === null
      ? [h.span.children("You")]
      : [h.span.children(recorderName(client, clients)), "No session linked"];
}
