import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { sharedElement } from "#/ui/sharedElement.ts";

import { detailNote } from "../overview/OverviewTable.ts";
import { describeAgentUpdate } from "./AgentUpdate.ts";

import type { Html } from "effect/ui/html";

import type { FleetMachine } from "./fleetView.ts";

const updateTones = { changes: "text-changes", sync: "text-sync", danger: "text-danger" };

export function machineIdentity<M>(
  h: Html.H<M>,
  { machine, name, processor, online }: FleetMachine,
  { hubVersion, compact }: { hubVersion: string; compact: boolean },
) {
  const update = describeAgentUpdate(machine, hubVersion);

  return h.span.class("flex min-w-0 items-center " + (compact ? "gap-3" : "gap-3.5")).children(
    h.span
      .class("shared-element shrink-0")
      .onMount(sharedElement({ name: "machine-art-" + machine.id }))
      .children(
        MachineArt(h, {
          key: machine.id,
          machine,
          className:
            "drop-shadow-[0_2px_2px_rgb(0_0_0/0.16)] " +
            (compact ? "w-8 " : "w-11.25 ") +
            (online ? "" : "grayscale"),
        }),
      ),
    h.span
      .class(
        "min-w-0 " + (compact ? "@machines:flex @machines:items-baseline @machines:gap-3" : ""),
      )
      .children(
        h.span
          .onMount(sharedElement({ name: "machine-name-" + machine.id }))
          .class(
            "shared-element block w-fit max-w-full truncate leading-snug font-semibold group-hover:text-accent-text " +
              (compact ? "text-[0.9375rem] " : "text-base ") +
              (online ? "text-ink" : "text-ink-muted"),
          )
          .children(name),
        h.span
          .attr("id", "machine-note-" + machine.id)
          .class(
            update === null
              ? detailNote(compact)
              : "block truncate text-[0.8125rem] leading-snug font-medium " +
                  updateTones[update.tone],
          )
          .children(update === null ? processor : update.label),
      ),
  );
}
