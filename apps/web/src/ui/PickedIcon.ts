import { Box, Folder } from "lucide";

import { isDeviceName, isLogoName } from "@fleetfrog/protocol/domain/iconCatalogue";

import { Icon } from "./Icon.ts";
import { LucideSymbol } from "./machineIcons/MachineIcon.ts";

import type { Html } from "effect/ui/html";

export function namedChoice(icon: string | null) {
  if (icon === null || icon.startsWith("data:")) {
    return null;
  }

  if (icon.startsWith("device:")) {
    const name = icon.slice(7);

    return isDeviceName(name) ? ({ _tag: "Device", name } as const) : null;
  }

  if (icon.startsWith("logo:")) {
    const name = icon.slice(5);

    return isLogoName(name) ? ({ _tag: "Logo", name } as const) : null;
  }

  return { _tag: "Symbol", name: icon } as const;
}

const fallbacks = { group: Folder, project: Box };

export function PickedIcon<M>(
  h: Html.H<M>,
  options: {
    key: string;
    icon: string | null;
    fallback: keyof typeof fallbacks;
    className: string;
  },
) {
  const { key, icon, fallback, className } = options;

  if (icon?.startsWith("data:")) {
    return h.img
      .attrs({ src: icon, alt: "" })
      .class("shrink-0 rounded-sm object-contain " + className);
  }

  const choice = namedChoice(icon);

  if (!choice) {
    return Icon(h, fallbacks[fallback], className);
  }

  if (choice._tag === "Symbol") {
    return LucideSymbol(h, { key, name: choice.name, className });
  }

  const logo = choice._tag === "Logo";

  return h.img
    .attrs({
      src: "/icons/" + (logo ? "logos" : "devices") + "/" + choice.name + ".svg",
      alt: "",
      draggable: "false",
    })
    .class("shrink-0 object-contain " + className, logo && "rounded-[20%] bg-logo-tile p-px");
}
