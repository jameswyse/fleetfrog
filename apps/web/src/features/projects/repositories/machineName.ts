import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export function machineName<M>(
  h: Html.H<M>,
  { key, machine, className }: { key: string; machine: Machine; className: string },
) {
  const online = machine.connection._tag === "Online";

  return h.span.class("flex min-w-0 items-center gap-2").children(
    h.span
      .class("size-2 shrink-0 rounded-full " + (online ? "bg-clean" : "bg-ink-muted"))
      .attrs({ "aria-hidden": "true", title: online ? "Online" : "Offline" }),
    MachineGlyph(h, { key, machine, className: "size-4.5 shrink-0 max-xs:hidden" }),
    h.span
      .class("min-w-0 leading-tight " + className)
      .attr("title", machineLabel(machine))
      .children(machineLabel(machine)),
    h.span.class("sr-only").children(online ? ", online" : ", offline"),
  );
}
