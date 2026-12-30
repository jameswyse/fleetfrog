import type { ReportedOrigin } from "@fleetfrog/protocol/domain/history";

export function reportedMachine(
  { machine, machineName }: ReportedOrigin,
  machines?: ReadonlyMap<string, string>,
) {
  return (machine && machines?.get(machine)) ?? machineName;
}

export function reportedBy(origin: ReportedOrigin, machines?: ReadonlyMap<string, string>) {
  const { app } = origin;
  const machineName = reportedMachine(origin, machines);

  return machineName ? `${app} on ${machineName}` : app;
}
