import { formatBytes } from "#/ui/formatBytes.ts";
import { backupsOnceFull } from "@fleetfrog/protocol/domain/keptBackups";

import type { BackupFrequency, BackupRetention } from "@fleetfrog/protocol/domain/backup";

const formatSpan = (unit: "year" | "month" | "week" | "day" | "hour") =>
  new Intl.NumberFormat(undefined, {
    style: "unit",
    unit,
    unitDisplay: "long",
    maximumFractionDigits: 0,
  });

const day = 24;

const spans = [
  { hours: 365 * day, format: formatSpan("year") },
  { hours: 30.4 * day, format: formatSpan("month") },
  { hours: 7 * day, format: formatSpan("week") },
  { hours: day, format: formatSpan("day") },
  { hours: 1, format: formatSpan("hour") },
];

function describeSpan(hours: number) {
  const span = spans.find((each) => hours >= each.hours * 2);

  return span?.format.format(hours / span.hours);
}

export function describeRetention(
  { every, ...retention }: BackupRetention & { readonly every: BackupFrequency },
  lastBytes: number | null,
) {
  const { count, hours } = backupsOnceFull(every, retention);
  const size = lastBytes === null ? null : formatBytes(count * lastBytes);

  if (count === 1) {
    return size === null
      ? "Keeps only the latest backup."
      : `Keeps only the latest backup, which is about ${size}.`;
  }

  const kept = `Keeps about ${count} backups from roughly the last ${describeSpan(hours)} and deletes the rest.`;

  return size === null
    ? kept
    : `${kept} If they're all as big as the newest, that's about ${size}.`;
}
