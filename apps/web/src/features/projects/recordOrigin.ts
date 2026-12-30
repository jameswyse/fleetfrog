import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { reportedBy } from "#/ui/reportedBy.ts";

import { numbered } from "../sessions/eventPlace.ts";
import { machineName, sessionTitle } from "../sessions/sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId, ReportedOrigin } from "@fleetfrog/protocol/domain/history";
import type { ProjectProblem } from "@fleetfrog/protocol/projects";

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
  readonly source: ProjectProblem["source"];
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

  return source === null || source.earlierReport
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
  const reporter = h.bdi
    .class("wrap-anywhere")
    .children(describeRecorder(h, key, { source, client, reportedOrigin }, names));

  if (!source) {
    return [reporter, client !== null && !reportedOrigin && "No session linked"];
  }

  const link = h.a
    .attr(
      "href",
      AppRoute.Session.href({
        params: { session: source.session },
        search: { project, at: source.from, ...numbered(source.numbering) },
      }),
    )
    .class("block max-w-full truncate leading-6 text-accent-text hover:underline sm:max-w-[32ch]")
    .children(source.earlierReport ? "Earlier report: " : "", sessionTitle(source));

  return source.earlierReport ? [reporter, link] : [link, reporter];
}
