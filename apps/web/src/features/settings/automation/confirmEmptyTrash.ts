import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { trashKeptUntil, type TrashDays } from "@fleetfrog/protocol/domain/automation";

import { machineBlocker } from "../../actions/actionAvailability.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function describeOldTrash(machines: ReadonlyArray<Machine>, days: TrashDays, now: number) {
  const old = machines
    .filter(
      (machine) =>
        machine.connection._tag === "Offline" || machineBlocker(machine, "Purge") === null,
    )
    .flatMap((machine) =>
      machine.trash.filter((trashed) => {
        const keptUntil = trashKeptUntil(trashed, machine, { emptyTrashDays: days });

        return keptUntil !== null && keptUntil.epochMilliseconds <= now;
      }),
    );

  if (old.length === 0) {
    return "There's nothing to delete yet.";
  }

  const size = formatBytes(old.reduce((total, { sizeBytes }) => total + sizeBytes, 0));

  return `${plural(old.length, "checkout is", "checkouts are")} already that old, taking up ${size}.`;
}

export function confirmEmptyTrash<M>(
  h: Html.H<M>,
  {
    machines,
    days,
    now,
    onClose,
    onConfirm,
  }: {
    readonly machines: ReadonlyArray<Machine>;
    readonly days: TrashDays;
    readonly now: number;
    readonly onClose: M;
    readonly onConfirm: M;
  },
) {
  return Dialog(h, {
    key: "empty-trash",
    title: `Empty the repos trash after ${days} days?`,
    open: true,
    onClose,
    describedBy: "empty-trash-warning",
    content: [
      h.div
        .class("space-y-4 text-sm")
        .children(
          h.p
            .attr("id", "empty-trash-warning")
            .children(
              "This permanently deletes checkouts, including any commits and files that exist nowhere else. FleetFrog won't ask again.",
            ),
          h.p.children(describeOldTrash(machines, days, now)),
          h.div
            .class("flex flex-wrap justify-end gap-3")
            .children(
              Button(h, { onPress: onClose }).attr("autofocus", "").children("Cancel"),
              Button(h, { tone: "danger", onPress: onConfirm }).children(
                `Delete after ${days} days`,
              ),
            ),
        ),
    ],
  });
}
