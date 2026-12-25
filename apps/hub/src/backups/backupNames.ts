import { randomUUID } from "node:crypto";
import path from "node:path";

import { Array, DateTime, Effect, FileSystem, Option, Order, Schema } from "effect";

import { keptBackups } from "@fleetfrog/protocol/domain/keptBackups";

import { HubConfig } from "../hubConfig.ts";

import type { BackupRetention, BackupSchedule } from "@fleetfrog/protocol/domain/backup";

const idFile = "backup-id";
const isId = Schema.is(Schema.String.check(Schema.isUUID()));

export const installationId = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { dataDirectory } = yield* HubConfig;
  const file = path.join(dataDirectory, idFile);

  const saved = (yield* fs.exists(file)) ? (yield* fs.readFileString(file)).trim() : "";

  if (isId(saved)) {
    return saved;
  }

  const id = randomUUID();
  yield* fs.makeDirectory(dataDirectory, { recursive: true });
  yield* fs.writeFileString(file, `${id}\n`);

  return id;
});

export const startNamingAfresh = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { dataDirectory } = yield* HubConfig;
  yield* fs.remove(path.join(dataDirectory, idFile), { force: true });
});

const timeInName = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z\.tar(?:\.age)?$/u;

const newestFirst = Order.mapInput(
  Order.flip(DateTime.Order),
  ({ startedAt }: { readonly startedAt: DateTime.DateTime }) => startedAt,
);

export function backupNames(folder: string | null, installation: string) {
  const prefix = `${folder === null ? "" : `${folder}/`}fleetfrog-${installation}-`;

  const startedAt = (time: DateTime.DateTime, encrypted = false) =>
    `${prefix}${DateTime.formatIso(time).replaceAll(/[:.-]/gu, "")}.tar${encrypted ? ".age" : ""}`;

  const backupsAmong = (keys: ReadonlyArray<string>, timeZone: string) =>
    keys.flatMap((key) => {
      const time = key.startsWith(prefix) ? timeInName.exec(key.slice(prefix.length)) : null;

      if (time === null) {
        return [];
      }

      const [, year, month, day, hour, minute, second, millis] = time;
      const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.${millis}Z`;

      return Option.toArray(DateTime.makeZoned(iso, { timeZone }))
        .filter((made) => [startedAt(made), startedAt(made, true)].includes(key))
        .map((made) => ({ key, startedAt: made }));
    });

  return {
    prefix,
    connectionTest: `${prefix}connection-test`,
    startedAt,
    expired: (
      keys: ReadonlyArray<string>,
      newest: string,
      { timeZone, ...retention }: BackupRetention & Pick<BackupSchedule, "timeZone">,
      unproven: ReadonlySet<string> = new Set(),
    ) => {
      const earlier = new Set([...keys, ...unproven].filter((key) => key !== newest));

      const backups = [
        ...backupsAmong([newest], timeZone),
        ...Array.sort(backupsAmong([...earlier], timeZone), newestFirst),
      ];

      const kept = keptBackups(
        backups.filter(({ key }) => !unproven.has(key)),
        retention,
      );

      const oldestKept = [...kept]
        .map((backup) => backup.startedAt)
        .reduce((oldest, time) => DateTime.min(oldest, time));

      const isExpired = (backup: (typeof backups)[number]) =>
        unproven.has(backup.key)
          ? DateTime.isLessThan(backup.startedAt, oldestKept)
          : !kept.has(backup);

      return backups.flatMap((backup) => (isExpired(backup) ? [backup.key] : []));
    },
  };
}
