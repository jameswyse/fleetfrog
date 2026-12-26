import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";

import {
  comparedToolNames,
  installedAgents,
  machinesWithAgents,
  missingAgents,
} from "./agentVersions.ts";
import { FactTable } from "./FactTable.ts";

import type { Html } from "effect/ui/html";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Fact } from "./FactTable.ts";

export function CodingAgents<M>(
  h: Html.H<M>,
  {
    machine,
    fleet: { hubVersion, machines },
    compare,
  }: {
    readonly machine: Machine;
    readonly fleet: Pick<Fleet, "hubVersion" | "machines">;
    readonly compare: M;
  },
) {
  const installed = installedAgents(machine);
  const missing = missingAgents(machine).map((tool) => comparedToolNames[tool]);
  const outdated = machine.codingAgents === null && agentBehindHub(machine, hubVersion);
  const muted = h.span.class("text-ink-muted");

  if (installed.length === 0 && !(machine.features.sessions && (outdated || missing.length > 0))) {
    return h.text("");
  }

  return FactTable(
    h,
    "Coding agents",
    [
      ...installed.map(({ tool, version }): Fact<M> => [
        comparedToolNames[tool],
        version === null
          ? muted.children("Installed, version unknown")
          : h.span.class("wrap-anywhere tabular-nums").children(version),
      ]),
      ["Not installed", missing.length > 0 && muted.children(missing.join(", "))],
      ["Not known yet", outdated && muted.children("Update the FleetFrog agent to see the rest")],
    ],
    machinesWithAgents(machines).length > 1 &&
      h.button
        .attrs({ type: "button", "aria-haspopup": "dialog" })
        .on("click", compare)
        .class("ms-auto min-h-7 rounded font-medium text-accent-text hover:underline max-xs:ms-0")
        .children("Compare versions"),
  );
}
