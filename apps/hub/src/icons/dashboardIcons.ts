import { MachineIcon } from "@fleetfrog/protocol/domain/machineIcon";
import { iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import { knownIcon, withPicture } from "./iconPictures.ts";

import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

const fixedNames = new Set([
  "logo:arch-linux",
  "logo:boat",
  "logo:debian-linux",
  "logo:docker",
  "logo:fedora",
  "logo:git",
  "logo:grafana",
  "logo:hetzner",
  "logo:home-assistant",
  "logo:immich",
  "logo:jellyfin",
  "logo:kubernetes",
  "logo:linux",
  "logo:microsoft-windows",
  "logo:nixos",
  "logo:nvidia",
  "logo:opnsense",
  "logo:pi-hole",
  "logo:plex",
  "logo:postgresql",
  "logo:proxmox",
  "logo:qnap",
  "logo:raspberry-pi",
  "logo:synology",
  "logo:tailscale",
  "logo:truenas",
  "logo:ubiquiti-unifi",
  "logo:ubuntu-linux",
  "logo:unraid",
  "device:macbook",
  "device:laptop",
  "device:mac-mini",
  "device:mac-studio",
  "device:mac-pro",
  "device:imac",
  "device:desktop",
  "device:gaming",
  "device:mini-pc",
  "device:sbc",
  "device:nas-2",
  "device:nas-4",
  "device:server",
  "device:shelf",
  "device:cabinet",
  "device:gpu",
  "device:router",
  "device:switch",
  "device:vm",
  "device:container",
  "device:cloud",
  "device:sandbox",
  "device:handheld",
  "device:tv-box",
  "device:phone",
  "device:tablet",
  "device:printer",
]);

function needsDevicePicture(icon: string) {
  return icon.startsWith("device:") && !fixedNames.has(icon);
}

export function displayedMachineIcon(icon: MachineIcon | null) {
  if (icon?._tag !== "Device") {
    return icon;
  }

  const id = "device:" + icon.name;

  return needsDevicePicture(id) && knownIcon(id) ? MachineIcon.cases.Image.make({ id }) : icon;
}

export function withDevicePicture<T extends { readonly icon: string | null }>(row: T) {
  return row.icon && needsDevicePicture(row.icon) ? withPicture(row) : row;
}

export function groupIconMode(version: string | undefined) {
  switch (version ?? "") {
    case iconVersion:
      return "open";
    case "2":
      return "logos";
    case "1":
      return "fixed";
    default:
      return "symbols";
  }
}

export type GroupIconMode = ReturnType<typeof groupIconMode>;

export function displayedGroup(group: MachineGroup, mode: GroupIconMode) {
  const { icon } = group;

  if (
    !icon?.includes(":") ||
    mode === "open" ||
    (mode === "logos" && icon.startsWith("logo:")) ||
    (mode !== "symbols" && (icon.startsWith("data:") || fixedNames.has(icon)))
  ) {
    return group;
  }

  return mode !== "symbols" && icon.startsWith("device:")
    ? withPicture(group)
    : { ...group, icon: null };
}

export function restoreGroupIcon(
  group: MachineGroup,
  current: MachineGroup | undefined,
  mode: GroupIconMode,
) {
  return current?.icon && displayedGroup(current, mode).icon === group.icon
    ? { ...group, icon: current.icon }
    : group;
}
