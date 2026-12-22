import { Folder } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { LucideSymbol } from "#/ui/machineIcons/MachineIcon.ts";

import type { Html } from "effect/ui/html";

import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

export function groupIcon<M>(h: Html.H<M>, { icon }: MachineGroup, className: string) {
  return h.span
    .class("group-mark")
    .children(
      icon === null
        ? Icon(h, Folder, className)
        : LucideSymbol(h, { key: "icon", name: icon, className }),
    );
}
