import { Cache, Effect, Option, Ref, Schema, Stream } from "effect";

import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { isDiskPast, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import {
  copiesBytes,
  diskUseBreakdown,
  measuredCopies,
  unchangedCopies,
} from "@fleetfrog/protocol/domain/diskUseSummary";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { blockedAction } from "./gitActions.ts";
import { revisionOf } from "./settingActions.ts";

import type { CopyScan, DiskMeasurement, DiskUse } from "@fleetfrog/protocol/domain/diskUse";
import type { MeasuredCopy } from "@fleetfrog/protocol/domain/diskUseSummary";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Grant } from "../approvals/approvalRequests.ts";

const largestCopies = 10;

export const MeasureDiskUse = Schema.Struct({
  machineId: MachineId,
  change: Schema.Literals(["Start", "Stop", "Copies"]),
});

function measuringProblem(machine: Machine) {
  const label = machineLabel(machine);

  if (!supports(machine, "disk-use")) {
    return `The FleetFrog agent on ${label} can't measure disk use.`;
  }

  if (machine.connection._tag === "Offline") {
    return `${label} is offline. Reconnect it first.`;
  }

  return machine.connection.capabilities.measuresDiskUse
    ? null
    : `Update the FleetFrog agent on ${label} before measuring its disk.`;
}

function measurementState(measurement: DiskMeasurement) {
  return measurement._tag === "Measuring"
    ? { state: measurement._tag, startedAt: measurement.startedAt.toJSON() }
    : measurement._tag === "Failed"
      ? { state: measurement._tag, message: measurement.message }
      : { state: measurement._tag };
}

function describeCopy({ use, repository }: MeasuredCopy) {
  return {
    repositoryKey: repository.key,
    path: use.path,
    bytes: use.bytes,
    rebuildableBytes: use.rebuildableBytes,
    ...(use.privateBytes !== undefined && { privateBytes: use.privateBytes }),
    ...(use.privateRebuildableBytes !== undefined && {
      privateRebuildableBytes: use.privateRebuildableBytes,
    }),
    changedAt: use.changedAt?.toJSON() ?? null,
    ...(use.incomplete && { incomplete: true }),
  };
}

function diskUseSummary(use: DiskUse, copies: ReadonlyArray<MeasuredCopy>) {
  const { used, groups, otherBytes } = diskUseBreakdown(use);
  const unchanged = unchangedCopies(copies, use);

  return {
    measuredAt: use.measuredAt.toJSON(),
    disk: {
      name: use.disk.name,
      totalBytes: use.disk.totalBytes,
      usedBytes: used,
      nearlyFull: isDiskPast(nearlyFullDisk.starts, use.disk),
    },
    groups: groups.map(({ kind, bytes, incomplete, parts }) => ({
      kind,
      bytes,
      ...(incomplete && { incomplete }),
      parts,
    })),
    everythingElseBytes: otherBytes,
    ...(use.largeItems && {
      otherLargeItems: use.largeItems.items.map(({ path, kind, bytes, incomplete }) => ({
        path,
        kind,
        bytes,
        ...(incomplete && { incomplete }),
      })),
    }),
    ...(use.localSnapshots && { localSnapshots: use.localSnapshots }),
    copies: { total: copies.length, bytes: copiesBytes(copies) },
    unchangedForAMonth: { total: unchanged.length, bytes: copiesBytes(unchanged) },
    largestCopies: copies.slice(0, largestCopies).map(describeCopy),
  };
}

export const diskUseActions = Effect.gen(function* () {
  const feed = yield* FleetFeed;
  const diskUse = yield* DiskUseMeasurements;
  const scope = yield* Effect.scope;

  const scans = yield* Cache.make<string, Ref.Ref<CopyScan | null>>({
    capacity: 64,
    timeToLive: "2 hours",
    lookup: () => Ref.make<CopyScan | null>(null),
  });

  const scanKey = (machine: Machine, latest: DiskUse | null) =>
    revisionOf("copies", [machine.id, machine.pairedAt, latest?.measuredAt]);

  const stateOf = (machineId: MachineId) =>
    diskUse.watch(machineId).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  const revisionFor = (machine: Machine, measurement: DiskMeasurement) =>
    revisionOf("disk-use", [machine.id, machine.pairedAt, measurementState(measurement)]);

  const read = Effect.fnUntraced(function* (fleet: Fleet, machine: Machine) {
    const { latest, measurement } = yield* stateOf(machine.id);
    const waiting = measurement._tag === "Measuring" && machine.connection._tag === "Offline";

    return {
      current: {
        machineId: machine.id,
        name: machineLabel(machine),
        blocked: waiting
          ? "Measurement will restart when the machine reconnects. Use change=Stop to cancel."
          : measuringProblem(machine),
        measurement: waiting
          ? { state: "WaitingForReconnect", startedAt: measurement.startedAt.toJSON() }
          : measurementState(measurement),
        latest: latest && diskUseSummary(latest, measuredCopies(latest, fleet, machine.id)),
      },
      revision: revisionFor(machine, measurement),
      help: "Give machineId and change. Start measures the main disk. Stop keeps the last result. Copies measures just repo copies. Check disk-use-copies for the result. The last full disk report stays. Incomplete sizes are lower bounds. otherLargeItems lists files and folders that no group counts. Running programs may be using temporary ones. localSnapshots counts a Mac's Time Machine snapshots, which keep the space of deleted files in use.",
    };
  });

  const readCopies = Effect.fnUntraced(function* (fleet: Fleet, machine: Machine) {
    const { latest } = yield* stateOf(machine.id);
    const pending = yield* Cache.getOption(scans, scanKey(machine, latest));
    const scan = Option.isSome(pending) ? yield* Ref.get(pending.value) : undefined;

    if (scan === null) {
      return {
        current: {
          machineId: machine.id,
          state: "Measuring",
          copies: [],
          total: 0,
          measuredAt: null,
        },
        help: "Check disk-use-copies again when the measurement finishes.",
      };
    }

    if (scan?._tag === "Failed") {
      return {
        current: {
          machineId: machine.id,
          state: "Failed",
          message: scan.message,
          copies: [],
          total: 0,
          measuredAt: null,
        },
        help: "Start another measurement in disk-use.",
      };
    }

    const use = scan ?? latest;
    const copies = use ? measuredCopies(use, fleet, machine.id) : [];

    return {
      current: {
        machineId: machine.id,
        measuredAt: use?.measuredAt.toJSON() ?? null,
        ...(use && "incomplete" in use && { incomplete: use.incomplete }),
        total: copies.length,
        copies: copies.map(describeCopy),
      },
      help: "Largest first. rebuildableBytes counts dependencies and build output. When available, privateBytes and privateRebuildableBytes estimate the parts that no other file shares. Measure in the disk-use area.",
    };
  });

  const run = Effect.fnUntraced(function* (
    caller: Grant,
    { machineId, change }: typeof MeasureDiskUse.Type,
    revision: string,
  ) {
    yield* caller.fleetActions;
    const fleet = yield* feed.current(caller.role, true);
    const machine = fleet.machines.find(({ id }) => id === machineId);
    const { measurement, latest } = yield* stateOf(machineId);

    if (!machine || revisionFor(machine, measurement) !== revision) {
      return yield* new ActionChanged();
    }

    const measuring = measurement._tag === "Measuring";

    if (change === "Stop") {
      if (!measuring) {
        return yield* blockedAction("Nothing is being measured on this machine.");
      }

      yield* diskUse.stop(machineId);

      return { help: "The measurement stopped. The disk-use area keeps the last result." };
    }

    const problem = measuring
      ? "This machine is already being measured."
      : measuringProblem(machine);

    if (problem) {
      return yield* blockedAction(problem);
    }

    if (change === "Copies") {
      const result = yield* Ref.make<CopyScan | null>(null);
      yield* Cache.set(scans, scanKey(machine, latest), result);
      yield* diskUse.measureCopies(machineId).pipe(
        Effect.flatMap((scan) => Ref.set(result, scan)),
        Effect.interruptible,
        Effect.forkIn(scope, { startImmediately: true }),
      );

      return {
        result: { state: "MeasuringCopies" },
        help: "Check disk-use-copies for the result. The last full disk report stays.",
      };
    }

    yield* Cache.invalidate(scans, scanKey(machine, latest));
    yield* diskUse.measure(machineId);

    return {
      result: measurementState((yield* stateOf(machineId)).measurement),
      help: "Check the disk-use area for the result.",
    };
  });

  return { read, readCopies, run };
});
