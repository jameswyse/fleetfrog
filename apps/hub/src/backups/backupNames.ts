import { randomUUID } from "node:crypto";
import path from "node:path";

import { DateTime, Effect, FileSystem, Schema } from "effect";

import { HubConfig } from "../hubConfig.ts";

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

export function backupNames(folder: string | null, installation: string) {
  const prefix = `${folder === null ? "" : `${folder}/`}fleetfrog-${installation}-`;

  const isBackup = (key: string) =>
    key.startsWith(prefix) && /^\d{8}T\d{6}Z\.tar$/u.test(key.slice(prefix.length));

  return {
    prefix,
    connectionTest: `${prefix}connection-test`,
    startedAt: (time: DateTime.Utc) =>
      `${prefix}${DateTime.formatIso(time).replaceAll(/[:-]|\.\d+/gu, "")}.tar`,
    expired: (keys: ReadonlyArray<string>, newest: string, keep: number) =>
      keys
        .filter((key) => key !== newest && isBackup(key))
        .toSorted()
        .toReversed()
        .slice(keep - 1),
  };
}
