import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { reportedBy } from "#/ui/reportedBy.ts";

import { numbered } from "../sessions/eventPlace.ts";
import { machineName, sessionTitle } from "../sessions/sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId, ReportedOrigin, SessionSource } from "@fleetfrog/protocol/domain/history";

import type { ClientNames } from "./clientNames.ts";

export const recorderName = (
  client: string,
  clients: ClientNames,
  origin?: ReportedOrigin | null,
) => (origin ? reportedBy(origin) : (clients.get(client) ?? `Client ${client.slice(0, 8)}`));

export interface RecorderNames {
  readonly icons: readonly PicturedMachine[];
  readonly clients: ClientNames;
  readonly machines: ReadonlyMap<string, string>;
}

interface Recorder {
  readonly source: SessionSource | null;
  readonly reportedOrigin?: ReportedOrigin | null | undefined;
  readonly client: string | null;
}

export function describeRecorder<M>(
  h: Html.H<M>,
  key: string,
  { source, client, reportedOrigin }: Recorder,
  names: RecorderNames,
) {
  if (client === null) {
    return "You";
  }

  return source === null
    ? recorderName(client, names.clients, reportedOrigin)
    : [
        agentNames[source.tool],
        " on ",
        MachineLabel(h, {
          key,
          id: source.machine,
          machines: names.icons,
          name: machineName(names, source.machine),
        }),
      ];
}

export function recordOrigin<M>(
  h: Html.H<M>,
  {
    source,
    client,
    reportedOrigin,
    key,
    project,
    ...names
  }: Recorder & RecorderNames & { readonly key: string; readonly project: typeof ProjectId.Type },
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
        h.span.children(describeRecorder(h, key, { source, client }, names)),
      ]
    : client === null
      ? [h.span.children("You")]
      : [
          h.bdi
            .class("wrap-anywhere")
            .children(recorderName(client, names.clients, reportedOrigin)),
          !reportedOrigin && "No session linked",
        ];
}
