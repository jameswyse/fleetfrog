import { Effect, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { tabVisible } from "#/rpc/tabVisible.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { protectedContainers } from "@fleetfrog/protocol/domain/containerControl";
import {
  ContainerSnapshot,
  inventoryStatus,
  resources,
  type Resource,
  type ResourceKind,
} from "@fleetfrog/protocol/domain/containers";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { DateTime } from "effect";

export class Inventories extends Query.StreamService<Inventories>()("web/Inventories", {
  args: {},
  success: watchResult(Schema.ReadonlyMap(MachineId, ContainerSnapshot)),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => {
      const readings = hub.watch((client) =>
        client.WatchContainers().pipe(
          Stream.scan(
            () => new Map<MachineId, ContainerSnapshot>(),
            (prior, rows) => {
              if (!rows.length) {
                return prior;
              }

              const next = new Map(prior);

              for (const row of rows) {
                next.set(row.machineId, row);
              }

              return next;
            },
          ),
          Stream.drop(1),
        ),
      );

      return tabVisible.pipe(
        Stream.changes,
        Stream.switchMap((visible) => (visible ? readings : Stream.empty)),
      );
    }),
  );
}

export const labels = {
  containers: "Containers",
  images: "Images",
  volumes: "Volumes",
  networks: "Networks",
};

export const statuses = {
  Update: "Update agent",
  Disabled: "Allow Docker",
  Waiting: "Waiting for agent",
  Offline: "Offline",
  Denied: "Access denied",
  Unavailable: "Docker offline",
  Missing: "No Docker",
  Remote: "Remote Docker",
  TooLarge: "Inventory too large",
  Stale: "Last reading",
  Ready: "Online",
};

export function machineInventory(
  machine: Machine,
  snapshot: ContainerSnapshot | undefined,
  now: DateTime.Utc,
) {
  const status = inventoryStatus(machine, snapshot, now);
  const inventory = status === "Disabled" || status === "Update" ? null : snapshot?.inventory;

  const capabilities =
    machine.connection._tag === "Online" ? machine.connection.capabilities : null;

  const protectedIds = protectedContainers(inventory?.containers ?? []);

  const projects = Map.groupBy(
    inventory?.containers.filter((c) => !c.oneOff) ?? [],
    (c) => c.project,
  );

  return {
    machine,
    projects,
    protectedIds,
    cleans:
      status === "Ready" &&
      capabilities?.cleansContainers === true &&
      capabilities.allowedTiers.includes("container-cleanup"),
    controls:
      status === "Ready" &&
      capabilities?.controlsContainers === true &&
      capabilities.allowedTiers.includes("container-control"),
    updatesServices: capabilities?.updatesServices === true,
    checksUpdates:
      status === "Ready" &&
      capabilities?.checksContainerUpdates === true &&
      capabilities.allowedTiers.includes("container-control"),
    readsLogs:
      capabilities?.readsContainerLogs === true &&
      capabilities.allowedTiers.includes("container-control"),
    supportsControl: capabilities?.controlsContainers === true,
    allowed:
      status === "Offline"
        ? snapshot !== undefined && snapshot.status !== "Disabled"
        : status !== "Disabled" && status !== "Update",
    missing: snapshot?.status === "Missing",
    id: machine.id,
    name: machineLabel(machine),
    status,
    inventory,
    at: snapshot?.sampledAt,
    online: machine.connection._tag === "Online",
    policyReadable:
      machine.connection._tag === "Online" && machine.connection.capabilities.policyReadable,
  } as const;
}

export type Host = ReturnType<typeof machineInventory>;

export function inventoryView(all: Host[], machine?: MachineId) {
  const allowed = all.filter((host) => host.allowed);
  const hosts = allowed.filter((host) => !host.missing);

  const shown = machine
    ? all.filter((host) => host.id === machine)
    : hosts.filter((host) => host.status === "Ready");

  return { hosts, shown, empty: !machine && allowed.length === 0 };
}

export const problem = (status: string) => status === "unhealthy" || status === "restarting";

function groupSize(host: Host, kind: ResourceKind, items: Resource[]) {
  if (
    kind === "images" &&
    host.inventory?.images.length === items.length &&
    host.inventory.imageBytes !== undefined
  ) {
    return formatBytes(host.inventory.imageBytes);
  }

  const sizes = new Map(items.map((item) => [item.id, item.size]));
  let bytes = 0;

  for (const size of sizes.values()) {
    if (size === undefined) {
      return null;
    }

    bytes += size;
  }

  return (kind === "images" && sizes.size > 1 ? "Up to " : "") + formatBytes(bytes);
}

export function groupedResources(
  hosts: Host[],
  kind: ResourceKind,
  search: string,
  { problemsOnly, updatesOnly }: { problemsOnly: boolean; updatesOnly?: boolean },
) {
  const q = search.trim().toLowerCase();

  const groups = hosts.flatMap((host) => {
    if (!host.inventory) {
      return [];
    }

    const rows = resources(host.inventory, kind).filter(
      (r) =>
        (!updatesOnly || r.container?.update?.status === "available") &&
        (!problemsOnly || (host.status === "Ready" && problem(r.status))) &&
        (!q ||
          [
            host.name,
            r.name,
            r.id,
            r.status,
            r.driver,
            r.container?.project,
            r.container?.service,
            r.container?.image,
            r.container?.ports.join(" "),
          ]
            .join(" ")
            .toLowerCase()
            .includes(q)),
    );

    return Array.from(
      Map.groupBy(rows, (item) => item.container?.project ?? null),
      ([project, items]) => ({
        host,
        project,
        items,
        size: groupSize(host, kind, items),
        updates: items.filter((item) => item.container?.update?.status === "available").length,
        problems: host.status === "Ready" ? items.filter((item) => problem(item.status)).length : 0,
      }),
    );
  });

  return groups.toSorted((a, b) => Number(b.problems > 0) - Number(a.problems > 0));
}

export function related(host: Host, kind: ResourceKind, item: Resource) {
  const inventory = host.inventory;

  if (!inventory) {
    return [];
  }

  const matches = new Set(item.containers);

  const kinds: ResourceKind[] =
    kind === "containers" ? ["images", "volumes", "networks"] : ["containers"];

  return kinds.flatMap((k) =>
    resources(inventory, k)
      .filter((row) => row.containers.some((id) => matches.has(id)))
      .map((row) => ({ kind: k, row })),
  );
}
