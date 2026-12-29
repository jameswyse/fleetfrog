import { Monitor } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const archiveRow = "flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3";
export const archiveDetails = "min-w-0 flex-1 space-y-0.5 wrap-anywhere max-md:basis-48";

export function ArchiveLabel<M>(
  h: Html.H<M>,
  label: string,
  path: string,
  machine: Machine | undefined,
  name: string,
) {
  return h.p
    .class("flex flex-wrap items-center gap-x-1.5 text-sm")
    .children(
      h.span.class("font-medium").children(label),
      h.span.class("text-ink-muted").children("on"),
      machine ? MachineGlyph(h, { key: machine.id + path, machine }) : Icon(h, Monitor),
      h.span.children(name),
    );
}
