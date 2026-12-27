import { Array, Schema } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { TrashTarget } from "@fleetfrog/protocol/domain/action";
import { maximumBatchRuns, type TargetedRun } from "@fleetfrog/protocol/domain/activity";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { confirmation } from "../actions/confirmation.ts";

import type { TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

export const PurgeSelection = Schema.Struct({
  entries: Schema.NonEmptyArray(Schema.Struct({ machineId: MachineId, target: TrashTarget })),
  only: Schema.NullOr(Schema.Struct({ name: Schema.String, machine: Schema.String })),
  checkoutBytes: Schema.Finite,
  total: Schema.Int,
});

function entryName({ item }: TrashEntry) {
  if (item._tag === "Stash") {
    return "this stash";
  }

  return item._tag === "Branch" ? item.branch.name : item.checkout.directoryName;
}

function oldestBatch(entries: Array.NonEmptyReadonlyArray<TrashEntry>) {
  const [first, ...rest] = Array.reverse(entries);

  return [first, ...rest.slice(0, maximumBatchRuns - 1)] as const;
}

export function purgeSelection(
  eligible: Array.NonEmptyReadonlyArray<TrashEntry>,
): typeof PurgeSelection.Type {
  const entries = eligible.length > maximumBatchRuns ? oldestBatch(eligible) : eligible;
  const only = entries.length === 1 ? entries[0] : null;

  return {
    total: eligible.length,
    entries: Array.map(entries, ({ machine, target }) => ({ machineId: machine.id, target })),
    only: only === null ? null : { name: entryName(only), machine: machineLabel(only.machine) },
    checkoutBytes: entries.reduce(
      (sum, { item }) => sum + (item._tag === "Checkout" ? item.checkout.sizeBytes : 0),
      0,
    ),
  };
}

export const PurgeDialog = confirmation(
  "PurgeDialog",
  PurgeSelection,
  (h, { entries, only, checkoutBytes, total }) => {
    const hasRefs = entries.some(({ target }) => target._tag !== "Checkout");

    const runs = Array.map(entries, ({ machineId, target }): TargetedRun => ({
      machineId,
      request: { _tag: "Purge", target },
    }));

    const more = total > entries.length;
    const count = entries.length.toLocaleString("en");

    const message = more
      ? `The oldest ${count} of ${total.toLocaleString("en")} items will be deleted permanently. Wait for the batch to finish and the list to update, then empty the repos trash again for the rest. `
      : only === null
        ? `${plural(entries.length, "item")} will be deleted permanently. `
        : `It will be deleted permanently from ${only.machine}. `;

    return {
      title: only === null ? "Empty the repos trash?" : `Permanently delete ${only.name}?`,
      tone: "danger",
      body: [
        h.p.children(
          message,
          checkoutBytes > 0 && `That frees ${formatBytes(checkoutBytes)} of checkouts. `,
          hasRefs &&
            "Commits nothing else holds are removed when Git next cleans up the repository. ",
          "This can't be undone.",
        ),
      ],
      action: {
        label: more
          ? `Delete ${count} items`
          : only === null
            ? "Empty the repos trash"
            : "Delete permanently",
        request: { _tag: "Targeted", runs },
      },
    };
  },
);
