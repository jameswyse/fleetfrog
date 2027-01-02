import { Container, EthernetPort, ShieldCheck, Signal, Wifi, type IconNode } from "lucide";

import { knownLinkType, type LinkType, type NetworkLink } from "@fleetfrog/protocol/domain/machine";

import { currentUsage } from "./fleetView.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const linkTypes = {
  ethernet: { label: "Ethernet", icon: EthernetPort },
  wifi: { label: "Wi-Fi", icon: Wifi },
  cellular: { label: "Mobile data", icon: Signal },
  virtual: { label: "Virtual adapter", icon: Container },
  vpn: { label: "VPN", icon: ShieldCheck },
} satisfies Record<LinkType, { readonly label: string; readonly icon: IconNode }>;

const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const linkSpeedUnits = [
  { unit: "Gb/s", size: 1000 ** 3 },
  { unit: "Mb/s", size: 1000 ** 2 },
] as const;

export function formatLinkSpeed(bitsPerSecond: number) {
  const { unit, size } =
    linkSpeedUnits.find((candidate) => bitsPerSecond >= candidate.size) ?? linkSpeedUnits[1];

  return `${oneDecimal.format(bitsPerSecond / size)} ${unit}`;
}

export interface ShownLink {
  readonly icon: IconNode;
  readonly description: string;
}

export function shownLink(link: NetworkLink | undefined): ShownLink | null {
  const type = link && knownLinkType(link);

  if (!link || !type) {
    return null;
  }

  const { label, icon } = linkTypes[type];

  return {
    icon,
    description:
      link.bitsPerSecond === undefined ? label : `${label}, ${formatLinkSpeed(link.bitsPerSecond)}`,
  };
}

export const currentLink = (machine: Machine) => shownLink(currentUsage(machine)?.networkLink);
