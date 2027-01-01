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
  staying: Schema.Array(
    Schema.Struct({
      machineId: MachineId,
      machine: Schema.String,
      count: Schema.Int,
      reason: Schema.String,
    }),
  ),
});

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });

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
  staying: (typeof PurgeSelection.Type)["staying"] = [],
): typeof PurgeSelection.Type {
  const entries = eligible.length > maximumBatchRuns ? oldestBatch(eligible) : eligible;
  const only = entries.length === 1 ? entries[0] : null;

  return {
    total: eligible.length,
    staying,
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
  (h, { entries, only, checkoutBytes, total, staying }) => {
    const hasRefs = entries.some(({ target }) => target._tag !== "Checkout");

    const runs = Array.map(entries, ({ machineId, target }): TargetedRun => ({
      machineId,
      request: { _tag: "Purge", target },
    }));

    const more = total > entries.length;
    const count = entries.length.toLocaleString("en");

    const held = (kind: TrashTarget["_tag"]) =>
      entries.filter(({ target }) => target._tag === kind).length;

    const described = list.format(
      [
        { count: held("Checkout"), one: "checkout", many: "checkouts" },
        { count: held("Branch"), one: "branch", many: "branches" },
        { count: held("Stash"), one: "stash", many: "stashes" },
      ].flatMap(({ count: number, one, many }) =>
        number === 0 ? [] : [plural(number, one, many)],
      ),
    );

    const message = more
      ? `The oldest ${count} of ${total.toLocaleString("en")} items will be deleted permanently. Wait for the batch to finish and the list to update, then empty the repos trash again for the rest. `
      : only === null
        ? `${described} will be deleted permanently. `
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
        ...staying.map(({ machineId, machine, count: left, reason }) =>
          h.p
            .key(machineId)
            .children(`${plural(left, "item")} on ${machine} will stay in the Trash. ${reason}.`),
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
