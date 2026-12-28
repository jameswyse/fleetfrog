import path from "node:path";

import { Cause, Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";

import { isWholeArchive, prepareArchive } from "../installation/archive.ts";
import { dumpFile } from "../installation/databaseBackup.ts";
import { InstallationFailure } from "../installation/installationFailure.ts";
import { newestMigration } from "../persistence/migrationHistory.ts";
import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";
import { encryptedTo, type AgeFailure } from "./ageFiles.ts";
import { BucketFailure } from "./bucketFailure.ts";

import type { PlatformError } from "effect/PlatformError";

import type { BackupProgress as Progress } from "@fleetfrog/protocol/domain/backup";

import type { BackupRun } from "./backupStore.ts";

const decodeLibrarySize = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ bytes: Schema.Finite })]),
);

export const archiveOf = Effect.fnUntraced(function* (directory: string, recipient: string | null) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const { write } = yield* prepareArchive(directory, {
    migration: yield* newestMigration,
  });

  const dump = yield* fs.stat(path.join(directory, dumpFile));

  const [library] =
    yield* sql`select coalesce(sum(size),0)::float8 as bytes from library_files where received`.pipe(
      Effect.flatMap(decodeLibrarySize),
    );

  const tar = yield* spawner.spawn(write("pipe"));

  const requireWhole = tar.exitCode.pipe(
    Effect.filterOrFail(
      isWholeArchive,
      () =>
        new InstallationFailure({
          message: "The hub couldn't read all of its files. Its log says which.",
        }),
    ),
  );

  const bytes: Stream.Stream<Uint8Array, PlatformError | AgeFailure> =
    recipient === null ? tar.stdout : yield* encryptedTo(recipient)(tar.stdout);

  return {
    content: Stream.concat(bytes, Stream.fromEffectDrain(requireWhole)),
    expectedBytes: Number(dump.size) + library.bytes,
  };
});

const isExplained = Schema.is(Schema.Union([BucketFailure, InstallationFailure]));

export const reasonFor = Effect.fnUntraced(function* (cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause);

  if (isExplained(error)) {
    return error.message;
  }

  if (isStorageError(error)) {
    yield* logStorageFailure(error);

    return "The hub couldn't read its database.";
  }

  yield* Effect.logError("A backup failed.", cause);

  return "The hub couldn't make the backup. Its log says why.";
});

export function progressAfter(
  runs: ReadonlyArray<BackupRun>,
): Pick<Progress, "running" | "finished" | "failed"> {
  const newest = runs.find(({ endedAt }) => endedAt !== null);
  const finished = runs.find(({ bytes }) => bytes !== null);

  return {
    running: null,
    finished:
      finished?.endedAt && finished.bytes !== null
        ? { at: finished.endedAt, bytes: finished.bytes }
        : null,
    failed:
      newest?.endedAt && newest.failure !== null
        ? { at: newest.endedAt, reason: newest.failure }
        : null,
  };
}
