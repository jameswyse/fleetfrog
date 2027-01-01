import { disksForTotal, diskUsedBytes } from "@fleetfrog/protocol/domain/disk";

import { currentReading, type ShownReadings } from "./liveReadings.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function share(used: number, total: number) {
  return total > 0 ? Math.min(1, used / total) : null;
}

export function fleetUtilization(machines: readonly Machine[], readings: ShownReadings) {
  let busyCores = 0;
  let cores = 0;
  let usedMemory = 0;
  let memory = 0;
  let usedDisk = 0;
  let disk = 0;

  for (const machine of machines) {
    const {
      connection,
      info: { system },
      usage,
      includeInFleetStats,
    } = machine;

    if (!includeInFleetStats || connection._tag !== "Online") {
      continue;
    }

    const current = currentReading(readings, machine);
    const report = connection.hasCurrentUsage ? usage : null;
    const reading = current?.stopped ? null : (current?.usage ?? report);

    if (system && reading) {
      if (reading.cpuUsedShare !== null) {
        cores += system.cpu.cores;
        busyCores += system.cpu.cores * reading.cpuUsedShare;
      }

      if (reading.memoryUsedBytes !== null) {
        memory += system.memoryBytes;
        usedMemory += Math.min(system.memoryBytes, reading.memoryUsedBytes);
      }
    }

    if (report) {
      for (const drive of disksForTotal(report.disks)) {
        disk += drive.totalBytes;
        usedDisk += diskUsedBytes(drive);
      }
    }
  }

  return {
    cpu: share(busyCores, cores),
    memory: share(usedMemory, memory),
    disk: share(usedDisk, disk),
  };
}
