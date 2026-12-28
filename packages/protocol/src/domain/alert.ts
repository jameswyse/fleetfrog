import { Schema, Struct } from "effect";

import { MachineId } from "./machine.ts";

export const AlertId = Schema.String.pipe(Schema.check(Schema.isUUID()), Schema.brand("AlertId"));
export type AlertId = typeof AlertId.Type;

export const AlertLevel = Schema.Literals(["critical", "warning"]);
export type AlertLevel = typeof AlertLevel.Type;

export const alertConditions = {
  "disk-nearly-full": { label: "Disk nearly full", level: "critical" },
  "tailscale-key-expired": { label: "Tailscale key expired", level: "critical" },
  "agent-update-failed": { label: "Agent update failed", level: "critical" },
  "integration-not-working": { label: "Integration not working", level: "critical" },
  "backup-failed": { label: "Backup failed", level: "critical" },
  "server-offline": { label: "Server offline", level: "warning" },
  "tailscale-key-expires-soon": { label: "Tailscale key expires soon", level: "warning" },
  "github-token-expires-soon": { label: "GitHub token expires soon", level: "warning" },
  "checkouts-unavailable": { label: "Checkouts unavailable", level: "warning" },
  "checkout-unreadable": { label: "Checkout can't be read", level: "warning" },
} as const satisfies Record<string, { readonly label: string; readonly level: AlertLevel }>;

export const AlertCondition = Schema.Literals(Struct.keys(alertConditions));
export type AlertCondition = typeof AlertCondition.Type;

export const ActiveAlert = Schema.Struct({
  id: AlertId,
  condition: Schema.String,
  level: AlertLevel,
  title: Schema.String,
  detail: Schema.String,
  path: Schema.String,
  startedAt: Schema.DateTimeUtc,
  machineId: Schema.NullOr(MachineId),
});
export type ActiveAlert = typeof ActiveAlert.Type;
