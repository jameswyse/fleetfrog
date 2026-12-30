import { Schema, DateTime } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";

import type { Machine } from "./fleet.ts";

const names = Schema.Array(Schema.String);

export const ImageCheck = Schema.Struct({
  status: Schema.Literals([
    "available",
    "current",
    "pinned",
    "unverified",
    "local",
    "signIn",
    "rateLimited",
    "unavailable",
  ]),
  checkedAt: Schema.DateTimeUtc,
  managedBy: Schema.NullOr(Schema.String),
});
export type ImageCheck = typeof ImageCheck.Type;

export const Container = Schema.Struct({
  stoppedAt: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Count),
  replacement: Schema.optionalKey(Schema.Literals(["updating", "previous", "failed", "blocked"])),
  update: Schema.optionalKey(ImageCheck),
  id: Schema.String,
  name: Schema.String,
  image: Schema.String,
  imageId: Schema.String,
  protected: Schema.optionalKey(Schema.Boolean),
  oneOff: Schema.optionalKey(Schema.Boolean),
  created: Count,
  state: Schema.String,
  exitCode: Schema.optionalKey(Count),
  health: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  service: Schema.NullOr(Schema.String),
  ports: names,
  volumes: names,
  networks: names,
});
export type Container = typeof Container.Type;

export const ImageOrigin = Schema.Literals(["built", "registry"]);

export const Inventory = Schema.Struct({
  imageBytes: Schema.optionalKey(Count),
  checkingUpdates: Schema.optionalKey(Schema.Boolean),
  containers: Schema.Array(Container),
  images: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      held: Schema.optionalKey(Schema.Boolean),
      origin: Schema.optionalKey(ImageOrigin),
      tags: Schema.NullOr(names),
      created: Schema.Int,
      size: Count,
    }),
  ),
  volumes: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      driver: Schema.String,
      size: Schema.optionalKey(Count),
      createdAt: Schema.optionalKey(Schema.String),
    }),
  ),
  networks: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, driver: Schema.String }),
  ),
});
export type Inventory = typeof Inventory.Type;

export const ContainerReading = Schema.TaggedUnion({
  Ready: { inventory: Inventory },
  Missing: {},
  Unavailable: {},
  Denied: {},
  Remote: {},
  TooLarge: {},
});
export type ContainerReading = typeof ContainerReading.Type;

export const ContainerSnapshot = Schema.Struct({
  machineId: MachineId,
  status: Schema.Literals([
    "Disabled",
    "Ready",
    "Missing",
    "Unavailable",
    "Denied",
    "Remote",
    "TooLarge",
  ]),
  sampledAt: Schema.NullOr(Schema.DateTimeUtc),
  inventory: Schema.NullOr(Inventory),
});
export type ContainerSnapshot = typeof ContainerSnapshot.Type;

export const ResourceKind = Schema.Literals(["containers", "images", "volumes", "networks"]);
export type ResourceKind = typeof ResourceKind.Type;

export const ContainerQuery = Schema.Struct({
  machine: Schema.optionalKey(MachineId),
  kind: Schema.optionalKey(ResourceKind),
  composeProject: Schema.optionalKey(Schema.NonEmptyString),
  status: Schema.optionalKey(Schema.NonEmptyString),
  offset: Schema.optionalKey(Count),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type ContainerQuery = typeof ContainerQuery.Type;

export const Resource = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  containers: names,
  driver: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Count),
  created: Schema.optionalKey(Schema.Int),
  container: Schema.optionalKey(Container),
});
export type Resource = typeof Resource.Type;

export const ContainerPage = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      machineId: MachineId,
      name: Schema.String,
      status: Schema.String,
      sampledAt: ContainerSnapshot.fields.sampledAt,
      imageBytes: Schema.optionalKey(Count),
      checkingUpdates: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  kind: ResourceKind,
  items: Schema.Array(Schema.Struct({ machineId: MachineId, ...Resource.fields })),
  nextOffset: Schema.NullOr(Count),
});

export function resources(inventory: Inventory, kind: ResourceKind): Resource[] {
  const { containers } = inventory;

  if (kind === "containers") {
    return containers.map((container) => ({
      id: container.id,
      name: container.name,
      status: container.health === "unhealthy" ? "unhealthy" : container.state,
      containers: [container.id],
      ...(container.size !== undefined && { size: container.size }),
      container,
    }));
  }

  const links = new Map<string, string[]>();

  for (const c of containers) {
    for (const key of kind === "images" ? [c.imageId] : c[kind]) {
      const ids = links.get(key) ?? [];
      ids.push(c.id);
      links.set(key, ids);
    }
  }

  const use = (key: string, held = false) => {
    const ids = links.get(key) ?? [];

    return { containers: ids, status: ids.length ? "used" : held ? "reserved" : "unused" };
  };

  if (kind === "images") {
    return inventory.images.map((image) => ({
      id: image.id,
      name: image.tags?.join(", ") || image.id.slice(0, 19),
      size: image.size,
      created: image.created,
      ...use(image.id, image.held),
    }));
  }

  return inventory[kind].map((item) => ({
    id: "id" in item ? item.id : item.name,
    name: item.name,
    driver: item.driver,
    ...("size" in item && { size: item.size }),
    ...use(item.name),
  }));
}

export function inventoryStatus(
  machine: Machine,
  snapshot: ContainerSnapshot | undefined,
  now: DateTime.Utc,
) {
  const connection = machine.connection;

  if (connection._tag === "Offline") {
    return "Offline";
  }

  const caps = connection.capabilities;

  if (!caps.reportsContainers) {
    return "Update";
  }

  if (!caps.policyReadable || !caps.allowedTiers.includes("containers")) {
    return "Disabled";
  }

  if (!snapshot || snapshot.status === "Disabled") {
    return "Waiting";
  }

  if (snapshot.status !== "Ready") {
    return snapshot.status;
  }

  if (
    !snapshot.sampledAt ||
    DateTime.isLessThan(snapshot.sampledAt, connection.since) ||
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(snapshot.sampledAt) > 360000
  ) {
    return "Stale";
  }

  return "Ready";
}
