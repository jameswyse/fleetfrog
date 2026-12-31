import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { agentUpdateAvailable } from "@fleetfrog/protocol/domain/agentUpdate";

import { FactTable } from "./FactTable.ts";
import { currentUsage } from "./fleetView.ts";
import { comparedToolNames, installedAgents, listAgents, missingAgents } from "./toolVersions.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Fact } from "./FactTable.ts";

export function CodingAgents<M>(
  h: Html.H<M>,
  {
    machine,
    hubVersion,
    compare,
  }: {
    readonly machine: Machine;
    readonly hubVersion: string;
    readonly compare: M;
  },
) {
  if (!supports(machine, "sessions")) {
    return h.text("");
  }

  const installed = installedAgents(machine);
  const missing = missingAgents(machine);
  const running = currentUsage(machine)?.runningCodingAgents;
  const muted = h.span.class("text-ink-muted");

  const compareButton = h.button
    .attrs({ type: "button", "aria-haspopup": "dialog" })
    .on("click", compare)
    .class("ms-auto min-h-7 rounded font-medium text-accent-text hover:underline max-xs:ms-0")
    .children("Compare tool versions");

  const reportsAgents = machine.features.sessions && machine.codingAgents?.length !== 0;

  if (installed.length === 0 && !reportsAgents && running === undefined) {
    return compareButton;
  }

  return FactTable(
    h,
    "Coding agents",
    [
      ["Running processes", running?.toString()],
      ...installed.map(({ tool, version }): Fact<M> => [
        comparedToolNames[tool],
        version === null
          ? muted.children("Installed, version unknown")
          : h.span.class("wrap-anywhere tabular-nums").children(version),
      ]),
      ["Not installed", missing.length > 0 && muted.children(listAgents(missing))],
      [
        "Not known yet",
        machine.codingAgents === null &&
          muted.children(
            agentUpdateAvailable(machine, hubVersion)
              ? "Update the FleetFrog agent to see the rest"
              : "Waiting for the FleetFrog agent’s first check",
          ),
      ],
    ],
    compareButton,
  );
}
