import { formatBytes } from "#/ui/formatBytes.ts";
import { diskLabel, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import { sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import type { AlertCondition, AlertTurnedOff } from "@fleetfrog/protocol/domain/alert";

const { share, availableBytes, shareOfAnyDisk } = nearlyFullDisk.starts;
const percent = (portion: number) => `${Math.round(portion * 100)}%`;

export const alertDescriptions: Record<AlertCondition, string> = {
  "disk-nearly-full": `${percent(share)} full with under ${formatBytes(availableBytes)} free, or ${percent(shareOfAnyDisk)} full at any size`,
  "server-offline": "Out of contact for 5 minutes, unless it's a development computer",
  "tailscale-key-expires-soon": "Within 14 days",
  "tailscale-key-expired": "Until it's renewed",
  "agent-update-failed": "The update failed, or the agent didn't come back",
  "checkouts-unavailable": "A machine can't reach them for 15 minutes",
  "checkout-unreadable": "Git can't read it for 15 minutes",
  "integration-not-working": "Its key or token is refused, or reads fail for an hour",
  "github-token-expires-soon": "Within 14 days",
  "backup-failed": "Until the next one works",
};

const integrationNames = new Map<string, string>(
  Object.entries({
    ...sandboxProviderNames,
    github: "GitHub",
    tailscale: "Tailscale",
  }),
);

export function describeSubject(
  { condition, subject = "", machineId }: AlertTurnedOff,
  machineNames: ReadonlyMap<string, string>,
) {
  if (machineId !== null) {
    const machine = machineNames.get(machineId) ?? "a machine";
    const within = subject.slice(machineId.length + 1);

    if (within === "") {
      return machine;
    }

    return `${condition === "disk-nearly-full" ? diskLabel({ name: within }) : within} on ${machine}`;
  }

  if (condition === "backup-failed") {
    return `backups to the ${subject}`;
  }

  return integrationNames.get(subject) ?? subject.replace("github/", "GitHub for ");
}
