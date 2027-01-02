import { Schema } from "effect";

import type { AgentOperation, AgentPermission } from "./agentSettings.ts";
import type { MachineInfo } from "./machine.ts";

export const AgentFeature = Schema.Literals([
  "repositories",
  "sessions",
  "containers",
  "disk-use",
  "files",
  "updates",
  "permissions",
]);
export type AgentFeature = typeof AgentFeature.Type;

export interface SupportingMachine {
  readonly info: Pick<MachineInfo, "supports">;
}

const beforeAgentsReportedSupport: ReadonlyArray<string> = [
  "repositories",
  "sessions",
  "containers",
  "disk-use",
  "files",
  "updates",
  "permissions",
];

export function supports({ info }: SupportingMachine, feature: AgentFeature): boolean {
  return (info.supports ?? beforeAgentsReportedSupport).includes(feature);
}

const permissionFeatures = {
  repositories: "repositories",
  git: "repositories",
  cleanup: "repositories",
  update: "updates",
  sessions: "sessions",
  containers: "containers",
  "container-control": "containers",
  "container-cleanup": "containers",
  send: "files",
  receive: "files",
  "t3-projects": "repositories",
  skills: "repositories",
  "library-folders": "files",
} as const satisfies Record<AgentPermission, AgentFeature>;

export function supportsPermission(
  machine: SupportingMachine,
  permission: AgentPermission,
): boolean {
  return supports(machine, "permissions") && supports(machine, permissionFeatures[permission]);
}

export function supportsAnyPermission(machine: SupportingMachine): boolean {
  return (
    supports(machine, "permissions") &&
    Object.values(permissionFeatures).some((feature) => supports(machine, feature))
  );
}

export function supportsOperation(machine: SupportingMachine, operation: AgentOperation): boolean {
  return operation._tag === "Permission"
    ? supportsPermission(machine, operation.tier)
    : supportsAnyPermission(machine);
}
