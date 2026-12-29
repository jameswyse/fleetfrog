import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";

import type { Html } from "effect/ui/html";

import type { FilterPicture } from "./filterFields.ts";

export function choiceLabel<M>(
  h: Html.H<M>,
  key: string,
  label: string,
  picture: FilterPicture | undefined,
) {
  if (picture === undefined) {
    return label;
  }

  return typeof picture === "string" || picture === null
    ? ProjectLabel(h, key, { name: label, icon: picture })
    : MachineLabel(h, { key, name: label, machine: picture });
}
