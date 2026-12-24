import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

export const featureLabels = {
  repositories: "Repositories",
  sessions: "Agent sessions",
} satisfies Record<MachineFeature, string>;
