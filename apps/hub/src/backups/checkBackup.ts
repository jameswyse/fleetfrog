import { createHash } from "node:crypto";

import { DateTime, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { detailsFile, dumpFile } from "../installation/databaseBackup.ts";
import { InstallationFailure } from "../installation/installationFailure.ts";
import { decryptedWith, type AgeFailure, type AgeKey } from "./ageFiles.ts";
import { BucketFailure } from "./bucketFailure.ts";

import type { Scope } from "effect";
import type { HttpClient } from "effect/http";

import type { BackupCheck, BackupRun } from "./backupStore.ts";

const daysBetweenChecks = 6;

type Destination = Pick<BackupCheck, "endpoint" | "bucket" | "prefix">;

export const isCheckOf = (check: BackupCheck, { endpoint, bucket, prefix }: Destination) =>
  check.endpoint === endpoint && check.bucket === bucket && check.prefix === prefix;

export const isCheckDue = (
  last: BackupCheck | null,
  now: BackupCheck,
  earlierRuns: ReadonlyArray<BackupRun>,
) =>
  last === null ||
  !isCheckOf(last, now) ||
  last.recipient !== now.recipient ||
  DateTime.isLessThanOrEqualTo(DateTime.add(last.at, { days: daysBetweenChecks }), now.at) ||
  earlierRuns.some(
    ({ bytes, startedAt }) => bytes === null && DateTime.isGreaterThan(startedAt, last.at),
  );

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

const readToTheEnd = `tar --extract --to-command="$READ_EACH_FILE" ${dumpFile} ${detailsFile}
result=$?
cat > /dev/null
exit $result`;

export const keyLost = () =>
  new InstallationFailure({
    message:
      "The hub saved this backup but lost the key to it, so it kept the older ones. You can open it with the key you saved. To give the hub a new key, turn encryption off, then on again.",
  });

export const unreadable = () =>
  new InstallationFailure({
    message: "The hub couldn't read the backup back from the bucket, so it kept the older ones.",
  });

const reasonOf = ({ cause }: AgeFailure) => (cause instanceof BucketFailure ? cause : unreadable());

export const readWholeBackup = Effect.fn("BucketBackups.readWholeBackup")(function* ({
  download,
  uploaded,
  key,
}: {
  readonly download: Effect.Effect<
    Stream.Stream<Uint8Array, BucketFailure>,
    BucketFailure,
    HttpClient.HttpClient | Scope.Scope
  >;
  readonly uploaded: { readonly bytes: number; readonly fingerprint: string };
  readonly key: AgeKey | null;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const downloaded = fingerprinted(
    (yield* download).pipe(
      Stream.limitBytes<BucketFailure | InstallationFailure, never>(uploaded.bytes, () =>
        Stream.fail(unreadable()),
      ),
    ),
  );

  const content =
    key === null
      ? downloaded.content
      : yield* decryptedWith(key)(downloaded.content).pipe(
          Effect.mapBoth({ onSuccess: Stream.mapError(reasonOf), onFailure: reasonOf }),
        );

  const reader = yield* spawner.spawn(
    ChildProcess.make("sh", ["-c", readToTheEnd], {
      env: { READ_EACH_FILE: readEachFile },
      extendEnv: true,
      stdout: "ignore",
      stderr: "inherit",
    }),
  );

  yield* Stream.run(content, reader.stdin).pipe(Effect.catchTag("PlatformError", unreadable));

  const isReadable =
    (yield* reader.exitCode) === 0 && (yield* downloaded.fingerprint) === uploaded.fingerprint;

  return yield* isReadable ? Effect.void : unreadable();
}, Effect.scoped);
