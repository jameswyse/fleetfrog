import { clear, holding, unknown } from "./alertAnswer.ts";

import type { BackupProgress } from "@fleetfrog/protocol/domain/backup";

import type { AlertAnswer } from "./alertAnswer.ts";

export interface BackupDestination {
  readonly destination: "bucket" | "folder";
  readonly progress: Pick<BackupProgress, "failed" | "finished">;
}

export const backupAnswers = (
  destinations: ReadonlyArray<BackupDestination>,
): ReadonlyArray<AlertAnswer> =>
  destinations.map(({ destination, progress: { failed, finished } }) => {
    const asked = { condition: "backup-failed", subject: destination } as const;

    if (failed !== null) {
      return holding(asked, {
        since: failed.at,
        title: `Backup to the ${destination} failed`,
        detail: failed.reason,
        fixPath: "/settings/backups",
        machineId: null,
      });
    }

    return finished === null ? unknown(asked) : clear(asked);
  });
