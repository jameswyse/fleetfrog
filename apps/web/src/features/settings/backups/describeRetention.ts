import { backupsOnceFull } from "@fleetfrog/protocol/domain/keptBackups";

import type { BackupFrequency, BackupRetention } from "@fleetfrog/protocol/domain/backup";

export function describeRetention({
  every,
  ...retention
}: BackupRetention & { readonly every: BackupFrequency }) {
  const { count } = backupsOnceFull(every, retention);

  return count === 1
    ? "Keeps only the latest backup in each destination."
    : `Keeps about ${count} backups in each destination.`;
}
