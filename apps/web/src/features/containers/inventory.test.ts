import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { cleanupMachineName } from "@fleetfrog/protocol/domain/containerCleanup";
import { resources, type ContainerSnapshot } from "@fleetfrog/protocol/domain/containers";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { at, machine, offline } from "../fleet/testFleet.ts";
import { groupedResources, inventoryView, machineInventory, related } from "./inventory.ts";

const online = {
  ...machine,
  connection: {
    _tag: "Online",
    since: at,
    capabilities: {
      reportsContainers: true,
      policyReadable: true,
      updatesItself: false,
      allowedTiers: ["containers"],
    },
  },
} as const;

test("clean-up reviews distinguish machines with the same name", () => {
  const a = {
    ...machine,
    customName: "Studio",
    id: MachineId.make("aaaa1000-0000-4000-8000-000000000000"),
  };

  const b = { ...a, id: MachineId.make("aaaa2000-0000-4000-8000-000000000000") };

  assert.equal(cleanupMachineName(a, [a]), "Studio");
  assert.equal(cleanupMachineName(a, [a, b]), "Studio (aaaa1)");
  assert.equal(cleanupMachineName(b, [a, b]), "Studio (aaaa2)");
});

const worker = {
  id: "worker",
  name: "queue",
  image: "worker:latest",
  imageId: "image",
  created: 1,
  state: "exited",
  health: null,
  project: "jobs",
  service: "worker",
  ports: [],
  networks: [],
  volumes: ["data"],
};

const snapshot: ContainerSnapshot = {
  machineId: machine.id,
  status: "Ready",
  sampledAt: at,
  inventory: {
    containers: [
      worker,
      {
        ...worker,
        id: "standalone",
        name: "proxy",
        project: null,
        state: "running",
        health: "unhealthy",
        volumes: [],
      },
    ],
    images: [{ id: "image", tags: ["worker:latest"], created: 1, size: 15 }],
    networks: [],
    volumes: [{ name: "data", driver: "local" }],
  },
};

test("inactive machines stay out of problem lists and disallowed readings disappear", () => {
  const stale = machineInventory(online, snapshot, DateTime.addDuration(at, { minutes: 7 }));
  assert.equal(stale.status, "Stale");
  const disconnected = machineInventory(offline, snapshot, at);
  assert.equal(disconnected.status, "Offline");
  assert.deepEqual(
    groupedResources([stale, disconnected], "containers", "", { problemsOnly: true }),
    [],
  );
  assert.equal(machineInventory(machine, snapshot, at).status, "Update");

  const disabled = machineInventory(
    {
      ...online,
      connection: {
        ...online.connection,
        capabilities: { ...online.connection.capabilities, allowedTiers: [] },
      },
    },
    snapshot,
    at,
  );

  assert.equal(disabled.status, "Disabled");
  assert.equal(disabled.inventory, null);
});

test("only machines with permission appear in Summary and only current readings appear together", () => {
  const ready = machineInventory(online, snapshot, at);
  const stopped = machineInventory(online, { ...snapshot, status: "Unavailable" }, at);
  const disconnected = machineInventory(offline, snapshot, at);
  const stale = machineInventory(online, snapshot, DateTime.addDuration(at, { minutes: 7 }));
  const waiting = machineInventory(online, undefined, at);
  const missing = machineInventory(online, { ...snapshot, status: "Missing" }, at);

  const disabled = machineInventory(
    {
      ...online,
      connection: {
        ...online.connection,
        capabilities: { ...online.connection.capabilities, allowedTiers: [] },
      },
    },
    snapshot,
    at,
  );

  const excluded = [
    disabled,
    machineInventory(machine, snapshot, at),
    machineInventory(offline, undefined, at),
    machineInventory(offline, { ...snapshot, status: "Disabled", inventory: null }, at),
  ];

  assert.equal(inventoryView(excluded).empty, true);
  assert.equal(inventoryView([waiting]).empty, false);
  assert.equal(inventoryView([missing]).empty, false);

  const hosts = [ready, stopped, disconnected, stale, waiting];
  const view = inventoryView([...hosts, missing, ...excluded]);
  assert.deepEqual(view.hosts, hosts);
  assert.deepEqual(view.shown, [ready]);
});

test("choosing a stopped or offline machine shows its last reading with the sample time", () => {
  for (const host of [
    machineInventory(online, { ...snapshot, status: "Unavailable" }, at),
    machineInventory(offline, snapshot, at),
  ]) {
    const { shown } = inventoryView([host], host.id);
    assert.equal(shown[0]?.at, at);
    assert.deepEqual(shown[0]?.inventory, snapshot.inventory);
    assert.equal(groupedResources(shown, "containers", "", { problemsOnly: false }).length, 2);
  }
});

test("standalone problems come first and a stopped service still uses its volume", () => {
  const host = machineInventory(online, snapshot, at);
  assert.deepEqual(
    groupedResources([host], "containers", "", { problemsOnly: false }).map(
      (group) => group.project,
    ),
    [null, "jobs"],
  );
  const jobs = groupedResources([host], "containers", "JOBS", { problemsOnly: false });
  const workerRow = jobs[0]?.items[0];
  assert(workerRow && host.inventory);
  assert.deepEqual(
    related(host, "containers", workerRow).map(({ row }) => row.id),
    ["image", "data"],
  );
  const volume = resources(host.inventory, "volumes")[0];
  assert(volume);
  assert.equal(volume.status, "used");
  assert.deepEqual(
    related(host, "volumes", volume).map(({ row }) => row.id),
    ["worker"],
  );
});

test("the updates filter counts only available services in each Compose project", () => {
  const inventory = snapshot.inventory;
  assert(inventory);

  const host = machineInventory(
    {
      ...online,
      connection: {
        ...online.connection,
        capabilities: {
          ...online.connection.capabilities,
          checksContainerUpdates: true,
          allowedTiers: ["containers", "container-control"],
        },
      },
    },
    {
      ...snapshot,
      inventory: {
        ...inventory,
        containers: [
          { ...worker, update: { status: "available", checkedAt: at, managedBy: "Watchtower" } },
          {
            ...worker,
            id: "current",
            update: { status: "current", checkedAt: at, managedBy: null },
          },
          {
            ...worker,
            id: "private",
            update: { status: "signIn", checkedAt: at, managedBy: null },
          },
        ],
      },
    },
    at,
  );

  assert(host.checksUpdates);

  const groups = groupedResources([host], "containers", "", {
    problemsOnly: false,
    updatesOnly: true,
  });

  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.updates, 1);
  assert.deepEqual(
    groups[0]?.items.map((item) => item.id),
    ["worker"],
  );
  assert.equal(machineInventory(online, snapshot, at).checksUpdates, false);
});

test("group sizes use Docker's total only for all images and never count a shared image twice", () => {
  const inventory = snapshot.inventory;
  assert(inventory);

  const images = ["web:1", "web:2", "db:1"].map((name) => ({
    id: name,
    tags: [name],
    size: 10000000,
    created: 1,
  }));

  const group = (q: string, imageBytes?: number) =>
    groupedResources(
      [
        machineInventory(
          online,
          {
            ...snapshot,
            inventory: { ...inventory, images, ...(imageBytes !== undefined && { imageBytes }) },
          },
          at,
        ),
      ],
      "images",
      q,
      { problemsOnly: false },
    )[0];

  assert.equal(group("", 21000000)?.size, "21 MB");
  assert.equal(group("web", 21000000)?.size, "Up to 20 MB");
  assert.equal(group("")?.size, "Up to 30 MB");
  assert.equal(group("db:1", 21000000)?.size, "10 MB");
});
