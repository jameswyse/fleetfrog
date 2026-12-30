import type { ReportedOrigin } from "@fleetfrog/protocol/domain/history";

export function reportedBy({ app, machineName }: ReportedOrigin) {
  return machineName ? `${app} on ${machineName}` : app;
}
