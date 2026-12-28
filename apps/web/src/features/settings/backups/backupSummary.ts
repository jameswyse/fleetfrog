import type { Html } from "effect/ui/html";

import type { BackupPolicy } from "@fleetfrog/protocol/domain/backup";

export const schedule = ({ every, hour, timeZone }: BackupPolicy) =>
  `Every ${every} at ${String(hour).padStart(2, "0")}:00 (${timeZone})`;

export const limits = [
  ["keep", "Latest"],
  ["keepDaily", "Daily"],
  ["keepWeekly", "Weekly"],
  ["keepMonthly", "Monthly"],
  ["keepYearly", "Yearly"],
] as const;

export function retention(plan: BackupPolicy) {
  return limits
    .flatMap(([key, label]) => (plan[key] > 0 ? [`${plan[key]} ${label.toLowerCase()}`] : []))
    .join(" · ");
}

export function policySummary<M>(h: Html.H<M>, policy: BackupPolicy) {
  return h.div
    .class("space-y-1 text-sm wrap-anywhere")
    .children(
      h.p(schedule(policy)),
      h.p("Keep " + retention(policy)),
      h.p.class("text-ink-muted").children("Older backups outside these limits are deleted."),
    );
}
