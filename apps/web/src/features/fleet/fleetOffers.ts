import { Download } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { agentsToUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
import { machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { IconNode } from "lucide";

interface Offer {
  readonly icon: IconNode;
  readonly label: string;
  readonly title: string;
  readonly detail: string;
  readonly version: string;
}

export interface ReleaseOffer extends Offer {
  readonly kind: "release";
}

export interface AgentUpdatesOffer extends Offer {
  readonly kind: "agentUpdates";
  readonly href: string;
}

export type FleetOffer = ReleaseOffer | AgentUpdatesOffer;

function agentUpdatesOffer(fleet: Fleet): ReadonlyArray<AgentUpdatesOffer> {
  const outdated = fleet.automation.updateAgents ? [] : agentsToUpdate(fleet);
  const [machine, ...others] = outdated;

  if (machine === undefined) {
    return [];
  }

  const offer = {
    kind: "agentUpdates",
    icon: Download,
    label: "Agent out of date",
    version: fleet.hubVersion,
  } as const;

  return others.length === 0
    ? [
        {
          ...offer,
          title: machineLabel(machine),
          detail: "The agent is out of date.",
          href: AppRoute.Machine.href({
            params: { machineId: machine.id },
            search: { tab: "settings" },
          }),
        },
      ]
    : [
        {
          ...offer,
          title: `${plural(outdated.length, "agent")} are out of date`,
          detail: new Intl.ListFormat("en-AU").format(outdated.map(machineLabel)),
          href: AppRoute.Fleet.href(),
        },
      ];
}

export function fleetOffers(fleet: Fleet): ReadonlyArray<FleetOffer> {
  const { hubVersion, hubCommit, newerVersion } = fleet;

  return [
    ...(newerVersion === null
      ? []
      : [
          {
            kind: "release" as const,
            icon: Download,
            label: "Update available",
            title: `FleetFrog ${newerVersion} is available`,
            detail: `This hub runs ${buildName(hubVersion, hubCommit)}.`,
            version: newerVersion,
          },
        ]),
    ...agentUpdatesOffer(fleet),
  ];
}
