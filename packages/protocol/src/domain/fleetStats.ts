import { disksForTotal, type Disk } from "./disk.ts";

interface ReportingMachine {
  readonly includeInFleetStats?: boolean;
  readonly system: {
    readonly cpu: { readonly cores: number };
    readonly memoryBytes: number;
  } | null;
  readonly usage: { readonly disks: readonly Disk[] } | null;
}

function total(values: readonly number[]) {
  const known = values.filter((value) => value > 0);

  return {
    machines: known.length,
    total: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
  };
}

export function fleetStats(machines: readonly ReportingMachine[]) {
  const included = machines.filter((machine) => machine.includeInFleetStats !== false);

  return {
    machines: included.length,
    cpuCores: total(included.map(({ system }) => system?.cpu.cores ?? 0)),
    memoryBytes: total(included.map(({ system }) => system?.memoryBytes ?? 0)),
    diskBytes: total(
      included.map(({ usage }) =>
        disksForTotal(usage?.disks ?? []).reduce((sum, disk) => sum + disk.totalBytes, 0),
      ),
    ),
  };
}
