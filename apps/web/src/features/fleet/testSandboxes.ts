import { DateTime } from "effect";

import type {
  AwakeSandbox,
  CloudSandboxesStatus,
  ConnectedSandboxProvider,
  EndedSandbox,
  SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

const gibibyte = 1024 ** 3;

export const greenhouse: AwakeSandbox = {
  id: "bx_23456789",
  name: "greenhouse",
  vcpus: 8,
  memoryBytes: 16 * gibibyte,
  startedWith: "Nightly tests",
  dollarsThisMonth: 1.5,
  awakeSince: DateTime.makeUnsafe("2026-12-28T11:48:00Z"),
  stops: { _tag: "At", time: DateTime.makeUnsafe("2026-12-28T12:48:00Z") },
  dollarsPerHour: 0.072,
  usage: { cpuShare: 0.83, memoryShare: 0.47 },
  disk: { share: 0.19, totalBytes: 111e9 },
};

export const compost: EndedSandbox = {
  id: "bx_98765432",
  name: "compost",
  vcpus: 4,
  memoryBytes: 8 * gibibyte,
  startedWith: null,
  dollarsThisMonth: 0.25,
  endedAt: DateTime.makeUnsafe("2026-12-28T11:51:00Z"),
  lifetime: { ranSeconds: 12_000, peakCpuShare: 0.91, peakMemoryShare: 0.62 },
  disk: { share: 0.24, totalBytes: 51e9 },
};

export const boatReading: SandboxReading = {
  readAt: DateTime.makeUnsafe("2026-12-28T12:00:00Z"),
  awake: [greenhouse],
  notAwake: [],
  ended: [],
  thisMonth: { since: DateTime.makeUnsafe("2026-12-01T00:00:00Z"), dollars: 25.2 },
};

export const trellis: AwakeSandbox = {
  id: "trellis",
  name: "trellis",
  vcpus: 2,
  memoryBytes: 4 * gibibyte,
  startedWith: null,
  dollarsThisMonth: null,
  awakeSince: null,
  stops: null,
  dollarsPerHour: null,
  usage: { cpuShare: 0.35, memoryShare: 0.5 },
  disk: { share: 0.3, totalBytes: 20e9 },
};

export const exeDevReading: SandboxReading = {
  readAt: DateTime.makeUnsafe("2026-12-28T12:00:00Z"),
  awake: [trellis],
  notAwake: [
    {
      id: "orchard",
      name: "orchard",
      vcpus: 4,
      memoryBytes: 1.5 * gibibyte,
      startedWith: null,
      dollarsThisMonth: null,
      state: "paused",
    },
  ],
  ended: [],
  thisMonth: null,
};

export const boat: ConnectedSandboxProvider = {
  provider: "boat",
  reading: boatReading,
  failure: null,
};

export const exeDev: ConnectedSandboxProvider = {
  provider: "exeDev",
  reading: exeDevReading,
  failure: null,
};

export const onlyBoat: CloudSandboxesStatus = { connected: [boat], before: null };
