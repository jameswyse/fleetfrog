import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { resources, type ContainerSnapshot } from "@fleetfrog/protocol/domain/containers";

import { at, machine, offline } from "../fleet/testFleet.ts";
import { groupedResources, machineInventory, related } from "./inventory.ts";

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
