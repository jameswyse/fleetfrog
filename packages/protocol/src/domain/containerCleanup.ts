import { Schema } from "effect";

import { protectedContainers } from "./containerControl.ts";
import { ImageOrigin, ResourceKind, resources, type Inventory } from "./containers.ts";
import { Count } from "./count.ts";
import { distinguishingPrefix } from "./distinguishingPrefix.ts";
import { machineLabel, type Machine } from "./fleet.ts";
import { MachineId } from "./machine.ts";

export function cleanupMachineName(machine: Machine, machines: readonly Machine[]) {
  const name = machineLabel(machine);

  const hint = distinguishingPrefix(
    machine.id,
    machines.filter((m) => machineLabel(m) === name),
  );

  return hint ? name + " (" + hint + ")" : name;
}

export const CleanupItem = Schema.Struct({
  origin: Schema.optionalKey(ImageOrigin),
  stoppedAt: Schema.optionalKey(Schema.String),
  kind: ResourceKind,
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  detail: Schema.String,
  size: Schema.NullOr(Count),
  createdAt: Schema.NullOr(Schema.String),
});
export type CleanupItem = typeof CleanupItem.Type;

export const CleanupQuery = Schema.Struct({
  machine: MachineId,
  kind: ResourceKind,
  ids: Schema.NonEmptyArray(Schema.NonEmptyString).check(Schema.isUnique()),
});
export type CleanupQuery = typeof CleanupQuery.Type;

export const CleanupSelection = Schema.Struct({
  machine: MachineId,
  items: Schema.NonEmptyArray(CleanupItem),
});
export type CleanupSelection = typeof CleanupSelection.Type;

export const cleanupKey = ({ kind, id }: Pick<CleanupItem, "kind" | "id">) => kind + "/" + id;

export function cleanupReview(
  inventory: Inventory,
  protectedIds = protectedContainers(inventory.containers),
) {
  const unmeasured = new Set<"containers" | "volumes">();
  const items: CleanupItem[] = [];
  const { containers, images, volumes, networks } = inventory;

  for (const c of containers) {
    if (c.state === "exited" && !c.replacement && !protectedIds.has(c.id)) {
      if (c.size === undefined) {
        unmeasured.add("containers");
        continue;
      }

      if (!c.stoppedAt) {
        continue;
      }

      items.push({
        kind: "containers",
        id: c.id,
        name: c.name,
        detail: c.image,
        stoppedAt: c.stoppedAt,
        size: c.size,
        createdAt: null,
      });
    }
  }

  for (const kind of ["images", "networks", "volumes"] as const) {
    const rows = resources(inventory, kind);

    for (const [index, row] of rows.entries()) {
      if (row.status !== "unused" || row.name.toLowerCase().includes("fleetfrog")) {
        continue;
      }

      const { id, name } = row;

      if (kind === "images") {
        if ((images[index]?.tags?.length ?? 0) > 1) {
          continue;
        }

        const origin = images[index]?.origin;
        items.push({
          ...(origin && { origin }),
          kind,
          id,
          name,
          detail: id.slice(7, 19),
          size: row.size ?? null,
          createdAt: null,
        });
      } else if (kind === "networks") {
        if (networks[index]?.driver !== "bridge" || name === "bridge") {
          continue;
        }

        items.push({ kind, id, name, detail: "bridge", size: null, createdAt: null });
      } else {
        const volume = volumes[index];

        if (volume?.driver !== "local" || !volume.createdAt) {
          continue;
        }

        if (volume.size === undefined) {
          unmeasured.add("volumes");
          continue;
        }

        items.push({
          kind,
          id,
          name,
          detail: "local",
          size: row.size ?? null,
          createdAt: volume.createdAt,
        });
      }
    }
  }

  return { items, unmeasured: [...unmeasured] };
}

export function cleanupCandidates(
  inventory: Inventory,
  protectedIds = protectedContainers(inventory.containers),
) {
  return cleanupReview(inventory, protectedIds).items;
}

export function validCleanup(items: readonly CleanupItem[], candidates: readonly CleanupItem[]) {
  if (!items.length || (items.length > 1 && items.some((item) => item.kind === "volumes"))) {
    return false;
  }

  const available = new Map(candidates.map((item) => [cleanupKey(item), item]));

  return items.every((item) => {
    const key = cleanupKey(item);
    const found = available.get(key);

    return (
      available.delete(key) &&
      found?.name === item.name &&
      found.detail === item.detail &&
      found.origin === item.origin &&
      found.stoppedAt === item.stoppedAt &&
      found.createdAt === item.createdAt &&
      found.size === item.size
    );
  });
}
