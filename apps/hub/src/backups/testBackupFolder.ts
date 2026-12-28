import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync } from "node:fs";
import path from "node:path";

import { Effect, FileSystem } from "effect";

import type { FolderLocation } from "./mountedFolder.ts";

export const prepareBackupFolder = Effect.fnUntraced(function* ({
  directory,
  mounts,
}: FolderLocation) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { mode: 0o700 });
  const fd = openSync(directory, "r");

  const id = /^mnt_id:\s+(\d+)$/mu.exec(
    readFileSync("/proc/self/fdinfo/" + String(fd), "utf8"),
  )?.[1];

  closeSync(fd);
  const marker = path.join(directory, ".fleetfrog-volume");
  const volume = randomUUID();
  const mount = String(id) + " 1 0:1 /test " + directory + " rw - nfs test:/drive rw";
  yield* fs.writeFileString(mounts, mount);
  yield* fs.writeFileString(marker, volume);

  return { mount, marker, volume, fs };
});
