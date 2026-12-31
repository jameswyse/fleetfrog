import { Layer } from "effect";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { TestAgentCertificate } from "../pairing/testAgentCertificate.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { AgentSessions } from "./agentSessions.ts";

export const TestAgentSessions = AgentSessions.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      MachineStore.layer,
      PollingStore.layer,
      DashboardPresence.layer,
      LiveUsage.layer,
      TestAgentCertificate,
    ),
  ),
  Layer.provideMerge(TestDatabase),
);
