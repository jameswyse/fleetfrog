import { once } from "node:events";

import { NodeStream } from "@effect/platform-node";
import { Config, Console, Effect, Option, Redacted, Stream } from "effect";

import { ageKeyIn, decryptedWith, type AgeKey } from "../backups/ageFiles.ts";
import { readBackupKey } from "../backups/backupKeyFile.ts";
import { InstallationFailure } from "./installationFailure.ts";

import type { Readable } from "node:stream";

import type { PlatformError } from "effect/PlatformError";

export type ArchiveFile = {
  readonly content: Stream.Stream<Uint8Array, PlatformError>;
  readonly key: Option.Option<AgeKey>;
};

const givenKey = Config.Redacted("FLEETFROG_BACKUP_KEY").pipe(Config.withDefault(null));

const keyForRestore = Effect.gen(function* () {
  const given = yield* givenKey;

  if (given === null) {
    return yield* readBackupKey;
  }

  const key = yield* ageKeyIn(Redacted.value(given));

  if (Option.isNone(key)) {
    return yield* new InstallationFailure({
      message:
        "Nothing was restored, because FLEETFROG_BACKUP_KEY isn't a backup key. A key starts with AGE-SECRET-KEY-.",
    });
  }

  return key;
});

export const openArchive = Effect.fnUntraced(function* (input: Readable) {
  yield* Effect.promise(() => once(input, "readable"));
  const start: unknown = input.read();
  const hasContent = Buffer.isBuffer(start);

  if (hasContent) {
    input.unshift(start);
  }

  const source = NodeStream.fromReadable<Uint8Array, PlatformError>({ evaluate: () => input });

  if (!hasContent || start.subarray(0, 3).toString() !== "age") {
    if ((yield* givenKey) !== null) {
      return yield* new InstallationFailure({
        message:
          "Nothing was restored, because FLEETFROG_BACKUP_KEY is set but this backup isn't encrypted. If it came from a bucket with encrypted backups, someone may have replaced it. To restore it anyway, unset FLEETFROG_BACKUP_KEY.",
      });
    }

    return { content: source, key: Option.none() } satisfies ArchiveFile;
  }

  const key = yield* keyForRestore;

  if (Option.isNone(key)) {
    return yield* new InstallationFailure({
      message:
        "Nothing was restored, because this backup is encrypted. Put its key in FLEETFROG_BACKUP_KEY, then try again. https://github.com/jameswyse/fleetfrog/blob/main/docs/backups.md#restore-an-encrypted-backup says how.",
    });
  }

  const decrypted = yield* decryptedWith(key.value)(source).pipe(
    Effect.mapError(
      (cause) =>
        new InstallationFailure({
          cause,
          message:
            "Nothing was restored, because this key doesn't open the backup. Use the key that the hub showed when the backup was made.",
        }),
    ),
  );

  const content = decrypted.pipe(
    Stream.catchTag("AgeFailure", () =>
      Stream.fromEffectDrain(Console.error("The encrypted backup is damaged or incomplete.")),
    ),
  );

  return { content, key } satisfies ArchiveFile;
});
