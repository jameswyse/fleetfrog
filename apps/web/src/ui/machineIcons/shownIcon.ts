import {
  isDeviceName,
  isLogoName,
  type DeviceName,
  type LogoName,
} from "@fleetfrog/protocol/domain/iconCatalogue";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineKind } from "@fleetfrog/protocol/domain/machine";

export type ShownIcon =
  | { readonly _tag: "Device"; readonly name: DeviceName }
  | { readonly _tag: "Logo"; readonly name: LogoName }
  | { readonly _tag: "Symbol"; readonly name: string }
  | { readonly _tag: "Image"; readonly id: string };

const appleModels = [
  ["MacBook", "macbook"],
  ["Mac mini", "mac-mini"],
  ["Mac Studio", "mac-studio"],
  ["Mac Pro", "mac-pro"],
  ["iMac", "imac"],
] as const;

const appleKinds = new Map<MachineKind | null, DeviceName>([
  ["laptop", "macbook"],
  ["mac-studio", "mac-studio"],
  ["desktop", "imac"],
]);

const cloudHosts = new Set(["Amazon EC2", "Google Compute Engine"]);

export function detectedIcon({ platform, system }: Machine["info"]): ShownIcon {
  const kind = system?.kind ?? null;

  if (platform === "darwin") {
    const model = appleModels.find(([name]) => system?.model?.name.startsWith(name));

    return { _tag: "Device", name: model?.[1] ?? appleKinds.get(kind) ?? "mac-mini" };
  }

  if (system?.model?.name.startsWith("Raspberry Pi")) {
    return { _tag: "Device", name: "sbc" };
  }

  if (kind === "linux") {
    return { _tag: "Logo", name: "linux" };
  }

  if (kind === "cloud") {
    const { hypervisor = null } = system ?? {};
    const hosted = hypervisor === null || cloudHosts.has(hypervisor);

    return { _tag: "Device", name: hosted ? "cloud" : "vm" };
  }

  return { _tag: "Device", name: kind ?? "server" };
}

export function shownIcon({ customIcon, info }: Pick<Machine, "customIcon" | "info">): ShownIcon {
  switch (customIcon?._tag) {
    case "Device": {
      const { name } = customIcon;

      return isDeviceName(name) ? { _tag: "Device", name } : detectedIcon(info);
    }

    case "Logo": {
      const { name } = customIcon;

      return isLogoName(name) ? { _tag: "Logo", name } : detectedIcon(info);
    }

    case "Symbol":
    case "Image":
      return customIcon;
    case undefined:
      return detectedIcon(info);

    default: {
      const _exhaustive: never = customIcon;

      return _exhaustive;
    }
  }
}
