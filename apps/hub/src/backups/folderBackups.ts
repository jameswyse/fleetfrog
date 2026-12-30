import path from "node:path";

import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Equal,
  Exit,
  FileSystem,
  Option,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { AuditLog } from "../activity/auditLog.ts";
import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import { InstallationFailure } from "../installation/installationFailure.ts";
import { supervise } from "../persistence/repeatInBackground.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { archiveOf, progressAfter, reasonFor } from "./backupArchive.ts";
import { BackupEncryption } from "./backupEncryption.ts";
import { backupNames } from "./backupNames.ts";
import { BackupStore, type FolderSettings } from "./backupStore.ts";
import { fingerprinted, readWholeBackup } from "./checkBackup.ts";
import { mountedFolder } from "./mountedFolder.ts";
import { nextBackup } from "./nextBackup.ts";

import type { BackupProgress } from "@fleetfrog/protocol/domain/backup";

export interface FolderRequest {
  readonly settings: FolderSettings;
  readonly recipient: string | null;
}

const runsOf = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      key: Schema.String,
      startedAt: Schema.DateTimeUtcFromDate,
      endedAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
      bytes: Schema.NullOr(Schema.Finite),
      failure: Schema.NullOr(Schema.String),
      stamp: Schema.NullOr(Schema.String),
      mayHaveUpload: Schema.Boolean,
    }),
  ),
);

const idle = { running: null, checked: null, finished: null, failed: null, next: null };

export const folderBackups = Effect.fnUntraced(function* (installation: string) {
  const { dataDirectory, backupFolder } = yield* HubConfig;
  const directory = path.resolve(dataDirectory, "scheduled-folder-backup");
  const fs = yield* FileSystem.FileSystem;
  const discard = fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore);
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;
  const store = yield* BackupStore;
  const encryption = yield* BackupEncryption;
  const drive = mountedFolder(backupFolder);
  const progress = yield* SubscriptionRef.make<BackupProgress>(idle);
  const requests = yield* Queue.sliding<FolderRequest>(1);
  const names = backupNames(null, installation);

  const now = Effect.fnUntraced(function* (request?: FolderRequest) {
    const settings = yield* SubscriptionRef.get(store.folder);
    const recipient = yield* SubscriptionRef.get(encryption.recipient);

    if (request) {
      yield* Queue.offer(requests, request);
    } else if (settings && !(yield* SubscriptionRef.get(progress)).running) {
      yield* Queue.offer(requests, { settings, recipient });
    }
  });

  let resume: string | undefined;

  const follow = Effect.fnUntraced(function* (settings: FolderSettings, recipient: string | null) {
    const {
      policy,
      drive: { identity },
    } = settings;

    const destination = installation + "/" + identity;

    const history =
      sql`select key,started_at as "startedAt",ended_at as "endedAt",bytes::float8 as bytes,
      failure,stamp,false as "mayHaveUpload" from folder_backups where destination=${destination} order by started_at desc`.pipe(
        Effect.flatMap(runsOf),
      );

    const fail = (key: string, reason: string) =>
      Effect.gen(function* () {
        yield* sql`update folder_backups set ended_at=clock_timestamp(), failure=${reason} where destination=${destination} and key=${key} and ended_at is null`;
        yield* audit.record({ _tag: "FolderBackupFailed", reason }, null);
      }).pipe(store.record);

    yield* Effect.gen(function* () {
      yield* discard;

      for (const run of yield* history) {
        if (!run.endedAt) {
          yield* fail(run.key, "The folder backup was interrupted.");
        }
      }
    }).pipe(Effect.withSpan("FolderBackups.recover", diagnostic("job")));

    const save = Effect.fnUntraced(function* (key: string) {
      const folder = yield* drive.connect(identity);
      yield* Effect.acquireRelease(
        fs.makeDirectory(directory, { recursive: true, mode: 0o700 }),
        () => discard,
      );
      const archive = yield* archiveOf(directory, recipient);
      const sending = fingerprinted(archive.content);

      let nextUpdate = yield* Clock.monotonicTimeNanos;

      const report = Effect.fnUntraced(function* (sent: number) {
        const tick = yield* Clock.monotonicTimeNanos;

        if (tick < nextUpdate) {
          return;
        }

        nextUpdate = tick + Duration.toNanosUnsafe(Duration.millis(250));
        yield* SubscriptionRef.update(progress, (status) => ({
          ...status,
          running: status.running && { ...status.running, sent },
        }));
      });

      const bytes = yield* folder.write(sending.content, report);

      yield* SubscriptionRef.update(progress, (status) => ({
        ...status,
        running: status.running && { ...status.running, sent: bytes, checking: true },
      }));

      const secret =
        recipient === null
          ? null
          : yield* encryption.key.pipe(
              Effect.mapError(
                (cause) =>
                  new InstallationFailure({
                    cause,
                    message:
                      "The hub lost its backup key. Turn encryption off and on to create a new key.",
                  }),
              ),
            );

      yield* readWholeBackup({
        download: folder.download,
        uploaded: { bytes, fingerprint: yield* sending.fingerprint },
        key: secret,
      }).pipe(
        Effect.catchTag("InstallationFailure", () =>
          Effect.fail(
            new InstallationFailure({
              message: "The folder backup failed its check. Earlier copies are safe.",
            }),
          ),
        ),
      );

      return yield* Effect.gen(function* () {
        const stamp = yield* folder.publish(key);
        yield* Effect.gen(function* () {
          yield* sql`update folder_backups set ended_at=clock_timestamp(),bytes=${bytes},stamp=${stamp} where destination=${destination} and key=${key}`;
          yield* sql`delete from folder_backups where destination=${destination} and failure is not null`;
          yield* audit.record({ _tag: "FolderBackupFinished", bytes }, null);
        }).pipe(sql.withTransaction);

        return folder;
      }).pipe(Effect.uninterruptible);
    });

    const backUp = Effect.gen(function* () {
      const startedAt = yield* DateTime.now;
      const key = names.startedAt(startedAt, recipient !== null);
      yield* sql`insert into folder_backups(destination,key,started_at) values (${destination},${key},${DateTime.toDateUtc(startedAt)})`;
      yield* SubscriptionRef.update(progress, (status) => ({
        ...status,
        running: { startedAt, sent: 0, checking: false },
      }));

      const saved = yield* save(key).pipe(
        Effect.timeoutOrElse({
          duration: "24 hours",
          orElse: () =>
            Effect.fail(
              new InstallationFailure({
                message: "The folder backup took too long. Check the drive.",
              }),
            ),
        }),
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            const cancelled =
              yield* sql`delete from folder_backups where destination=${destination} and key=${key} and ended_at is null returning key`.pipe(
                Effect.tapError(logStorageFailure),
                Effect.option,
              );

            if (Option.isSome(cancelled) && cancelled.value.length > 0) {
              resume = identity;
            }
          }),
        ),
        Effect.exit,
      );

      if (Exit.isFailure(saved)) {
        const reason = yield* reasonFor(saved.cause);
        yield* Effect.logWarning("Folder backup failed.", reason);

        yield* fail(key, reason);

        return;
      }

      const folder = saved.value;

      const files = new Map<string, string>();

      for (const run of yield* history) {
        if (!run.stamp) {
          continue;
        }

        if (run.key === key || (yield* folder.present(run.key, run.stamp))) {
          files.set(run.key, run.stamp);
        } else {
          yield* sql`delete from folder_backups where destination=${destination} and key=${run.key}`;
        }
      }

      for (const expired of names.expired([...files.keys()], key, policy)) {
        const recorded = files.get(expired);

        if (!recorded) {
          continue;
        }

        const removed = yield* folder.remove(expired, recorded).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Couldn’t remove an older folder backup.", error.message),
          ),
          Effect.option,
        );

        if (Option.isNone(removed)) {
          break;
        }

        yield* sql`delete from folder_backups where destination=${destination} and key=${expired}`;
      }
    }).pipe(
      Effect.scoped,
      Effect.withSpan("FolderBackups.backUp", diagnostic("job")),
      Effect.catchTag("BucketFailure", ({ message }) =>
        Effect.logWarning("Couldn’t check older folder backups.", message),
      ),
    );

    let inspect = true;

    return yield* Effect.forever(
      Effect.gen(function* () {
        const runs = yield* history.pipe(Effect.withSpan("FolderBackups.check", diagnostic("job")));
        const status = progressAfter(runs);
        const time = yield* DateTime.now;
        const next = nextBackup(policy, runs, time);
        const waiting = resume !== identity && DateTime.isGreaterThan(next, time);
        let failed = status.failed;

        if (inspect && waiting) {
          const available = yield* drive.connect(identity).pipe(Effect.scoped, Effect.result);

          if (available._tag === "Failure") {
            failed = { at: time, reason: available.failure.message };
          } else {
            inspect = false;
          }
        }

        yield* SubscriptionRef.set(progress, {
          ...status,
          failed,
          checked: status.finished && { at: status.finished.at },
          next,
        });

        if (waiting) {
          const manual = yield* Queue.take(requests).pipe(
            Effect.timeoutOption(Duration.min(DateTime.distance(time, next), Duration.minutes(5))),
          );

          if (Option.isNone(manual) || !Equal.equals(manual.value, { settings, recipient })) {
            return;
          }
        }

        resume = undefined;
        inspect = false;
        yield* backUp;
        yield* Queue.clear(requests);
      }),
    );
  });

  const run = Effect.forever(
    Effect.gen(function* () {
      const settings = yield* SubscriptionRef.get(store.folder);
      const recipient = yield* SubscriptionRef.get(encryption.recipient);

      const changed = Stream.zipLatest(
        SubscriptionRef.changes(store.folder),
        SubscriptionRef.changes(encryption.recipient),
      ).pipe(
        Stream.filter(([latest, key]) => !Equal.equals(latest, settings) || recipient !== key),
        Stream.runHead,
      );

      yield* SubscriptionRef.set(progress, idle);

      if (!settings) {
        yield* changed;

        return;
      }

      yield* Effect.raceFirst(
        changed,
        supervise(follow(settings, recipient), "Backing up to the mounted folder").pipe(
          Effect.andThen(Effect.sleep("1 minute")),
        ),
      );
    }),
  );

  return { progress, run, now, inspect: drive.inspect };
});
