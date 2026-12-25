import { createHash } from "node:crypto";

import { DateTime, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { detailsFile, dumpFile } from "../installation/databaseBackup.ts";
import { InstallationFailure } from "../installation/installationFailure.ts";
import { decryptedWith, type AgeFailure, type AgeKey } from "./ageFiles.ts";
import { BucketFailure } from "./bucketFailure.ts";

import type { HttpClient } from "effect/http";

import type { BackupCheck } from "@fleetfrog/protocol/domain/backup";

const daysBetweenChecks = 6;

export const isCheckDue = (
  last: BackupCheck | null,
  { encrypted, at }: Pick<BackupCheck, "encrypted" | "at">,
) =>
  last === null ||
  last.keyLost ||
  last.encrypted !== encrypted ||
  DateTime.isLessThanOrEqualTo(DateTime.add(last.at, { days: daysBetweenChecks }), at);

export function fingerprinted<E, R>(content: Stream.Stream<Uint8Array, E, R>) {
  const hash = createHash("sha256");

  return {
    content: Stream.tap(content, (chunk) => Effect.sync(() => hash.update(chunk))),
    fingerprint: Effect.sync(() => hash.copy().digest("hex")),
  };
}

const readEachFile = `if [ "$TAR_FILENAME" = ${dumpFile} ]; then
  pg_restore --file=/dev/null || exit
fi
cat > /dev/null`;

const unreadable = () =>
  new InstallationFailure({
    message:
      "The hub couldn't read the backup back from the bucket, so it deleted that backup and kept the older ones.",
  });

const reasonOf = ({ cause }: AgeFailure) => (cause instanceof BucketFailure ? cause : unreadable());

export const readWholeBackup = Effect.fn("BucketBackups.readWholeBackup")(function* ({
  download,
  uploaded,
  key,
}: {
  readonly download: Stream.Stream<Uint8Array, BucketFailure, HttpClient.HttpClient>;
  readonly uploaded: string;
  readonly key: AgeKey | null;
}) {
  const { content: downloaded, fingerprint } = fingerprinted(download);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const content =
    key === null
      ? downloaded
      : yield* decryptedWith(key)(downloaded).pipe(
          Effect.mapBoth({ onSuccess: Stream.mapError(reasonOf), onFailure: reasonOf }),
        );

  const tar = yield* spawner.spawn(
    ChildProcess.make("tar", ["--extract", `--to-command=${readEachFile}`, dumpFile, detailsFile], {
      stdout: "ignore",
      stderr: "inherit",
    }),
  );

  yield* Stream.run(content, tar.stdin).pipe(Effect.catchTag("PlatformError", () => Effect.void));

  const isReadable = (yield* tar.exitCode) === 0 && (yield* fingerprint) === uploaded;

  return yield* isReadable ? Effect.void : unreadable();
}, Effect.scoped);
