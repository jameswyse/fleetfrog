import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import {
  inventoryStatus,
  resources,
  type ContainerQuery,
} from "@fleetfrog/protocol/domain/containers";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { readContainers } from "../machines/containers.ts";

import type { FleetFeed } from "../catalogue/fleetFeed.ts";

export const listContainers = Effect.fn("Containers.list")(function* (
  feed: FleetFeed["Service"],
  { machine, kind = "containers", composeProject, status, limit = 30, offset = 0 }: ContainerQuery,
) {
  const caller = yield* CurrentCaller;

  if (caller.role !== "admin" || caller._tag !== "Grant") {
    return yield* new Denied();
  }

  yield* caller.containers;
  const fleet = yield* feed.current(caller.role);

  const snapshots = yield* readContainers(
    yield* SqlClient.SqlClient,
    machine ? [machine] : undefined,
  );

  const byId = new Map(snapshots.map((row) => [row.machineId, row]));
  const now = yield* DateTime.now;

  const machines = fleet.machines
    .filter((m) => supports(m, "containers") && (machine === undefined || m.id === machine))
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map((m) => {
      const snapshot = byId.get(m.id);
      const state = inventoryStatus(m, snapshot, now);

      return {
        machineId: m.id,
        name: machineLabel(m),
        status: state,
        sampledAt: snapshot?.sampledAt ?? null,
        ...(kind === "images" &&
          state === "Ready" &&
          snapshot?.inventory?.imageBytes !== undefined && {
            imageBytes: snapshot.inventory.imageBytes,
          }),
        ...(state === "Ready" && snapshot?.inventory?.checkingUpdates && { checkingUpdates: true }),
      };
    });

  const items = machines.flatMap(({ machineId, status: reading }) => {
    const inventory = byId.get(machineId)?.inventory;

    if (!inventory || reading === "Disabled" || reading === "Update") {
      return [];
    }

    const project =
      composeProject === undefined
        ? null
        : new Set(
            inventory.containers.filter((c) => c.project === composeProject).map((c) => c.id),
          );

    return resources(inventory, kind)
      .filter(
        (item) =>
          (status === "update"
            ? item.container?.update?.status === "available"
            : status === undefined || item.status === status) &&
          (!project || item.containers.some((id) => project.has(id))),
      )
      .map((item) => ({ ...item, machineId }));
  });

  return {
    kind,
    machines,
    items: items.slice(offset, offset + limit),
    nextOffset: items.length > offset + limit ? offset + limit : null,
  };
});
