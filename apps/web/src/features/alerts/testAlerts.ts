import { DateTime } from "effect";

import { AlertId } from "@fleetfrog/protocol/domain/alert";

import type { ActiveAlert, PastAlert } from "@fleetfrog/protocol/domain/alert";

export const testAlert = (index: number, changes: Partial<ActiveAlert> = {}): ActiveAlert => ({
  id: AlertId.make(`eeeeeeee-0000-4000-8000-${String(index).padStart(12, "0")}`),
  condition: "disk-nearly-full",
  subject: `disk/${index}`,
  level: "critical",
  title: "Disk nearly full on studio",
  detail: "Disk is 95% full, 5 GB free",
  path: `/alerts?alert=${index}`,
  fixPath: "/fleet",
  startedAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
  dismissed: false,
  machineId: null,
  ...changes,
});

export function pastTestAlert(index: number, changes: Partial<PastAlert> = {}): PastAlert {
  const { dismissed: _, ...alert } = testAlert(index);

  return {
    ...alert,
    endedAt: DateTime.makeUnsafe("2026-09-01T03:00:00Z"),
    endedBecause: "cleared",
    ...changes,
  };
}
