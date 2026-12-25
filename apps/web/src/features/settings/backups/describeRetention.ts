import { formatBytes } from "#/ui/formatBytes.ts";
import { backupsOnceFull } from "@fleetfrog/protocol/domain/keptBackups";

import type { BackupFrequency, BackupRetention } from "@fleetfrog/protocol/domain/backup";

const spans = (["year", "month", "week", "day"] as const).map((unit) => ({
  days: { year: 365, month: 30.4, week: 7, day: 1 }[unit],
  format: new Intl.NumberFormat(undefined, {
    style: "unit",
    unit,
    unitDisplay: "long",
    maximumFractionDigits: 0,
  }),
}));

function describeSpan(days: number) {
  const span = spans.find((each) => days >= each.days * 2);

  return span?.format.format(days / span.days) ?? "day";
}

export function describeRetention(
  { every, ...retention }: BackupRetention & { readonly every: BackupFrequency },
  lastBytes: number | null,
) {
  const { count, days } = backupsOnceFull(every, retention);

  if (count === 1) {
    return "Keeps only the latest backup.";
  }

  const kept = `Keeps about ${count} backups from the last ${describeSpan(days)} and deletes the rest.`;

  return lastBytes === null
    ? kept
    : `${kept} If they're all as big as the newest, that's about ${formatBytes(count * lastBytes)}.`;
}
