import { diskUsedBytes, shownDisk } from "@fleetfrog/protocol/domain/disk";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import { currentUsage } from "./fleetView.ts";
import { withLiveReading, type ShownReadings } from "./liveReadings.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function share(used: number, total: number) {
  return total > 0 ? used / total : null;
}

export function fleetUtilization(machines: readonly Machine[], readings: ShownReadings) {
  let busyCores = 0;
  let cores = 0;
  let usedMemory = 0;
  let memory = 0;
  let usedDisk = 0;
  let disk = 0;

  for (const machine of machines) {
    if (!machine.includeInFleetStats) {
      continue;
    }

    const usage = currentUsage(withLiveReading(machine, readings.get(machine.id) ?? null));

    if (!usage) {
      continue;
    }

    const { system } = machine.info;

    if (system) {
      const shares = usageShares(usage, system);

      if (shares.cpu !== null) {
        cores += system.cpu.cores;
        busyCores += system.cpu.cores * shares.cpu;
      }

      if (shares.memory !== null) {
        memory += system.memoryBytes;
        usedMemory += system.memoryBytes * shares.memory;
      }
    }

    const drive = shownDisk(usage.disks, machine.diskFigure);

    if (drive) {
      disk += drive.totalBytes;
      usedDisk += diskUsedBytes(drive);
    }
  }

  return {
    cpu: share(busyCores, cores),
    memory: share(usedMemory, memory),
    disk: share(usedDisk, disk),
  };
}
