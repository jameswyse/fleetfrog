import { DateTime } from "effect";

import { AlertId } from "@fleetfrog/protocol/domain/alert";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";

export const testAlert = (index: number, changes: Partial<ActiveAlert> = {}): ActiveAlert => ({
  id: AlertId.make(`eeeeeeee-0000-4000-8000-${String(index).padStart(12, "0")}`),
  condition: "disk-nearly-full",
  level: "critical",
  title: "Disk nearly full on studio",
  detail: "Disk is 95% full, 5 GB free",
  path: "/fleet",
  startedAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
  machineId: null,
  ...changes,
});
