import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sharedElement } from "#/ui/sharedElement.ts";

import { detailNote } from "../overview/OverviewTable.ts";
import { cornerDot, statusDot } from "./statusDot.ts";
import { compactHardwareName } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { DescribedMachine } from "./fleetView.ts";

const updateTones = { changes: "text-changes", sync: "text-sync", danger: "text-danger" };

export function machineIdentity<M>(
  h: Html.H<M>,
  { machine, name, hardware: shortName, online, agentUpdate: update }: DescribedMachine,
  { compact, marksStatus, row = false }: { compact: boolean; marksStatus: boolean; row?: boolean },
) {
  const { connection } = machine;
  const saysOffline = marksStatus && connection._tag === "Offline" && update?.state !== "missing";
  const besideName = row && compact && !saysOffline && update === null;

  const hardware =
    besideName && machine.info.system ? compactHardwareName(name, machine.info.system) : shortName;

  const hardwareClass = besideName
    ? "truncate text-[0.8125rem] leading-snug text-ink-muted"
    : detailNote(compact);

  const shownNote = "block truncate text-[0.8125rem] leading-snug font-medium ";

  return h.span
    .class(
      "flex min-w-0 items-center max-xs:flex-col max-xs:items-start max-xs:gap-1.5 " +
        (compact ? "gap-3" : "gap-3.5"),
    )
    .children(
      h.span.class("relative shrink-0").children(
        h.span
          .class("shared-element block")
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
        marksStatus && statusDot(h, { running: online, className: cornerDot }),
      ),
      h.span
        .class(
          "min-w-0 max-w-full " +
            (besideName
              ? "flex items-baseline gap-2"
              : compact
                ? "@machines:flex @machines:items-baseline @machines:gap-3"
                : ""),
        )
        .children(
          h.span
            .onMount(sharedElement({ name: "machine-name-" + machine.id }))
            .class(
              "shared-element block w-fit max-w-full truncate leading-snug font-semibold group-hover:text-accent-text " +
                (besideName ? "shrink-0 " : "") +
                (compact ? "text-[0.9375rem] " : "text-base ") +
                (online ? "text-ink" : "text-ink-muted"),
            )
            .attr("title", name)
            .children(name),
          h.span
            .attr("id", "machine-note-" + machine.id)
            .attr("title", besideName ? (hardware ?? undefined) : undefined)
            .class(
              saysOffline
                ? shownNote + "text-ink-muted"
                : update === null
                  ? hardwareClass
                  : shownNote + updateTones[update.tone],
            )
            .children(
              marksStatus && online && h.span.class("sr-only").children("Online. "),
              saysOffline
                ? connection.lastSeenAt === null
                  ? "Never connected"
                  : [
                      "Offline, seen ",
                      RelativeTime(h, { key: machine.id, props: { at: connection.lastSeenAt } }),
                    ]
                : (update?.label ?? hardware),
            ),
        ),
    );
}
