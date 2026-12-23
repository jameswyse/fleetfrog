import { Box, Folder } from "lucide";

import { Icon } from "./Icon.ts";
import { LucideSymbol } from "./machineIcons/MachineIcon.ts";

import type { Html } from "effect/ui/html";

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

  if (icon === null) {
    return Icon(h, fallbacks[fallback], className);
  }

  return icon.startsWith("data:")
    ? h.img.attrs({ src: icon, alt: "" }).class("shrink-0 rounded-sm object-contain " + className)
    : LucideSymbol(h, { key, name: icon, className });
}
