import { Schema } from "effect";

import { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

export const SwitchedFeature = Schema.Literals([...MachineFeature.literals, "menuBar"]);

export const featureLabels = {
  repositories: "Repositories",
  sessions: "Agent sessions",
  menuBar: "Menu bar",
} satisfies Record<typeof SwitchedFeature.Type, string>;
