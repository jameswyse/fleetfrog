import path from "node:path";

import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Equal,
  Exit,
  FileSystem,
  Layer,
  Option,
  Queue,
  Schedule,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { HttpClient } from "effect/http";

import { AuditLog } from "../activity/auditLog.ts";
import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import { supervise } from "../persistence/repeatInBackground.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { archiveOf, progressAfter, reasonFor } from "./backupArchive.ts";
import { BackupEncryption } from "./backupEncryption.ts";
import { backupNames, installationId } from "./backupNames.ts";
import { BackupStore, type BackupCheck, type StoredBackups } from "./backupStore.ts";
import {
  findBucket,
  longestTransfer,
  openBucket,
  type Bucket,
  type BucketLocation,
} from "./bucket.ts";
import {
  fingerprinted,
  isCheckDue,
  isCheckOf,
  keyLost,
  readWholeBackup,
  unreadable,
} from "./checkBackup.ts";
import { folderBackups, type FolderRequest } from "./folderBackups.ts";
import { nextBackup } from "./nextBackup.ts";

import type { ChildProcessSpawner } from "effect/process";
import type { SqlClient } from "effect/sql";

import type {
  BackupStatus,
  BackupProgress as Progress,
  BackupVolume,
} from "@fleetfrog/protocol/domain/backup";

import type { LibraryStorage } from "../library/libraryStorage.ts";
import type { BucketFailure } from "./bucketFailure.ts";

const longestWait = Duration.minutes(5);
type BackupRequest = { readonly settings: StoredBackups; readonly recipient: string | null };

export class BucketBackups extends Context.Service<
  BucketBackups,
  {
    readonly progress: SubscriptionRef.SubscriptionRef<Progress>;
    readonly folderProgress: SubscriptionRef.SubscriptionRef<Progress>;
    readonly inspect: Effect.Effect<BackupVolume, BucketFailure>;
    readonly backUpToFolder: (request?: FolderRequest) => Effect.Effect<void>;
    readonly watch: Stream.Stream<BackupStatus>;
    readonly find: (
      settings: Omit<BucketLocation, "addressing"> & Pick<StoredBackups, "folder">,
    ) => Effect.Effect<StoredBackups["addressing"], BucketFailure>;
    readonly backUpNow: (request?: BackupRequest) => Effect.Effect<void>;
    readonly keepBackingUp: Effect.Effect<never>;
  }
>()("fleetfrog/BucketBackups") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const store = yield* BackupStore;
      const { recipient: currentRecipient, key: backupKey } = yield* BackupEncryption;
      const audit = yield* AuditLog;
      const projects = yield* ProjectStore;
      const fs = yield* FileSystem.FileSystem;
      const { dataDirectory } = yield* HubConfig;

      const context = yield* Effect.context<
        | SqlClient.SqlClient
        | HubConfig
        | LibraryStorage
        | FileSystem.FileSystem
        | ChildProcessSpawner.ChildProcessSpawner
        | HttpClient.HttpClient
      >();

      const installation = yield* installationId;
      const folderRuns = yield* folderBackups(installation);
      const directory = path.join(path.resolve(dataDirectory), "scheduled-backup");
      const requests = yield* Queue.sliding<BackupRequest | undefined>(1);

      const progress = yield* SubscriptionRef.make<Progress>({
        ...progressAfter(yield* store.runs),
        checked: null,
        next: null,
      });

      const recordFailure = (key: string, reason: string) =>
        store.record(
          Effect.andThen(
            store.fail(key, reason),
            audit.record({ _tag: "BackupFailed", reason }, null),
          ),
        );

      const discardDirectory = fs.remove(directory, { recursive: true, force: true });

      const clearUploads = Effect.fnUntraced(function* (bucket: Bucket) {
        const left = (yield* store.runs).filter(({ mayHaveUpload }) => mayHaveUpload);

        yield* Effect.forEach(
          left,
          ({ key }) => bucket.abandonUploads(key).pipe(Effect.andThen(store.uploadCleared(key))),
          { discard: true },
        ).pipe(
          Effect.catchTag("BucketFailure", ({ message }) =>
            Effect.logWarning("Couldn't remove an unfinished upload from the bucket.").pipe(
              Effect.annotateLogs({ reason: message }),
            ),
          ),
        );
      });

      const recover = Effect.fnUntraced(function* (bucket: Bucket) {
        yield* Effect.ignore(discardDirectory);
        const stopped = (yield* store.runs).filter(({ endedAt }) => endedAt === null);

        yield* Effect.forEach(stopped, ({ key }) =>
          recordFailure(key, "The backup was interrupted before it finished."),
        );

        yield* clearUploads(bucket);
      });

      const transfer = Effect.fnUntraced(function* (
        bucket: Bucket,
        key: string,
        connectionTest: string,
        recipient: string | null,
      ) {
        yield* bucket.check(connectionTest);

        yield* Effect.acquireRelease(
          Effect.andThen(
            discardDirectory,
            fs.makeDirectory(directory, { recursive: true, mode: 0o700 }),
          ),
          () => Effect.ignore(discardDirectory),
        );

        const { content, expectedBytes } = yield* archiveOf(directory, recipient);
        const sending = fingerprinted(content);

        const bytes = yield* bucket.upload({
          key,
          content: sending.content,
          expectedBytes,
          onSent: (sent) =>
            SubscriptionRef.update(progress, (current) => ({
              ...current,
              running: current.running && { ...current.running, sent },
            })),
        });

        return { bytes, fingerprint: yield* sending.fingerprint };
      }, Effect.scoped);

      const check = Effect.fnUntraced(function* ({
        bucket,
        key,
        uploaded,
        subject,
      }: {
        readonly bucket: Bucket;
        readonly key: string;
        readonly uploaded: { readonly bytes: number; readonly fingerprint: string };
        readonly subject: Omit<BackupCheck, "at">;
      }) {
        const opensWith =
          subject.recipient === null
            ? null
            : yield* backupKey.pipe(Effect.mapError(() => keyLost()));

        const now = { ...subject, at: yield* DateTime.now };

        if (!isCheckDue(yield* store.lastCheck, now)) {
          return;
        }

        yield* store.recordCheck(null);

        yield* SubscriptionRef.update(progress, (current) => ({
          ...current,
          running: current.running && { ...current.running, checking: true },
        }));

        yield* readWholeBackup({ download: bucket.download(key), uploaded, key: opensWith }).pipe(
          Effect.timeoutOrElse({
            duration: longestTransfer(uploaded.bytes),
            orElse: () => Effect.fail(unreadable()),
          }),
          Effect.retry({
            schedule: Schedule.exponential("5 seconds"),
            times: 3,
            while: (error) => error._tag === "BucketFailure" && error.passing,
          }),
        );

        yield* store.recordCheck(now);
      });

      const backUp = Effect.fn(
        "BucketBackups.backUp",
        diagnostic("job"),
      )(function* (settings: StoredBackups, bucket: Bucket, recipient: string | null) {
        const names = backupNames(settings.folder, installation);
        const startedAt = yield* DateTime.now;
        const key = names.startedAt(startedAt, recipient !== null);

        yield* store.start(key, startedAt);

        yield* SubscriptionRef.update(progress, (current) => ({
          ...current,
          running: { startedAt, sent: 0, checking: false },
        }));

        const transferred = yield* transfer(bucket, key, names.connectionTest, recipient).pipe(
          Effect.onInterrupt(() =>
            bucket
              .abandonUploads(key)
              .pipe(Effect.timeout("10 seconds"), Effect.andThen(store.forget(key)), Effect.ignore),
          ),
          Effect.tap((uploaded) =>
            check({
              bucket,
              key,
              uploaded,
              subject: {
                endpoint: settings.endpoint,
                bucket: settings.bucket,
                prefix: names.prefix,
                recipient,
              },
            }),
          ),
          Effect.exit,
        );

        if (Exit.isFailure(transferred)) {
          yield* recordFailure(key, yield* reasonFor(transferred.cause));

          return yield* clearUploads(bucket);
        }

        const { bytes } = transferred.value;

        yield* store.record(
          Effect.andThen(
            store.finish(key, bytes),
            audit.record({ _tag: "BackupFinished", bytes }, null),
          ),
        );

        yield* clearUploads(bucket);

        const unproven = yield* store.unproven;

        return yield* bucket.list(names.prefix).pipe(
          Effect.flatMap((keys) =>
            Effect.forEach(
              names.expired(keys, key, settings, unproven),
              (expired) =>
                bucket.remove(expired).pipe(Effect.andThen(store.forgetUnproven(expired))),
              { discard: true },
            ),
          ),
          Effect.catchTag("BucketFailure", ({ message }) =>
            Effect.logWarning("Couldn't delete older backups from the bucket.").pipe(
              Effect.annotateLogs({ reason: message }),
            ),
          ),
        );
      });

      const waitAndBackUp = Effect.fnUntraced(function* (settings: StoredBackups, bucket: Bucket) {
        const [runs, last] = yield* Effect.all([store.runs, store.lastCheck]).pipe(
          Effect.withSpan("BucketBackups.check", diagnostic("job")),
        );

        const now = yield* DateTime.now;
        const next = nextBackup(settings, runs, now);
        const { prefix } = backupNames(settings.folder, installation);

        yield* SubscriptionRef.set(progress, {
          ...progressAfter(runs),
          checked:
            last !== null && isCheckOf(last, { ...settings, prefix }) ? { at: last.at } : null,
          next,
        });

        const due = DateTime.isLessThanOrEqualTo(next, now)
          ? Option.some(undefined)
          : yield* Queue.take(requests).pipe(
              Effect.timeoutOption(Duration.min(DateTime.distance(now, next), longestWait)),
            );

        if (Option.isSome(due)) {
          const recipient = yield* SubscriptionRef.get(currentRecipient);
          const request = due.value;

          if (request && !Equal.equals(request, { settings, recipient })) {
            return;
          }

          yield* clearUploads(bucket).pipe(
            Effect.withSpan("BucketBackups.clearUploads", diagnostic("job")),
            Effect.andThen(backUp(settings, bucket, recipient)),
            Effect.onInterrupt(() => Queue.offer(requests, request)),
          );
          yield* Queue.clear(requests);
        }
      });

      const follow = Effect.fnUntraced(function* (settings: StoredBackups) {
        const bucket = openBucket(settings);
        yield* recover(bucket).pipe(Effect.withSpan("BucketBackups.recover", diagnostic("job")));

        return yield* Effect.forever(waitAndBackUp(settings, bucket));
      });

      const followWithoutStopping = (settings: StoredBackups) =>
        supervise(follow(settings), "Backing up to the bucket").pipe(
          Effect.andThen(Effect.sleep("1 minute")),
          Effect.forever,
        );

      const idle = SubscriptionRef.set(progress, {
        running: null,
        finished: null,
        failed: null,
        checked: null,
        next: null,
      }).pipe(Effect.andThen(Effect.never));

      const untilChanged = Effect.gen(function* () {
        const settings = yield* SubscriptionRef.get(store.settings);
        const recipient = yield* SubscriptionRef.get(currentRecipient);

        yield* Effect.raceFirst(
          settings === null ? idle : followWithoutStopping(settings),
          Stream.zipLatest(
            SubscriptionRef.changes(store.settings),
            SubscriptionRef.changes(currentRecipient),
          ).pipe(
            Stream.filter(
              ([latest, encryptsTo]) => latest !== settings || encryptsTo !== recipient,
            ),
            Stream.runHead,
          ),
        );
      });

      return {
        progress,
        folderProgress: folderRuns.progress,
        inspect: folderRuns.inspect,
        backUpToFolder: folderRuns.now,
        watch: Stream.zipLatestAll(
          SubscriptionRef.changes(store.folder),
          SubscriptionRef.changes(folderRuns.progress),
          SubscriptionRef.changes(store.settings),
          SubscriptionRef.changes(progress),
          SubscriptionRef.changes(currentRecipient),
          SubscriptionRef.changes(store.savedPolicy),
        ).pipe(
          Stream.map(([folder, folderProgress, settings, latest, recipient, savedPolicy]) => ({
            ...(!folder && !settings && savedPolicy && { savedPolicy }),
            mounted: folder ? { ...folder, ...folderProgress } : undefined,
            ...latest,
            encrypted: recipient !== null,
            settings: settings && Struct.omit(settings, ["secretAccessKey", "addressing"]),
          })),
        ),
        find: Effect.fn("BucketBackups.find")(({ folder, ...location }) =>
          findBucket(location, backupNames(folder, installation).connectionTest).pipe(
            Effect.provideContext(context),
          ),
        ),
        backUpNow: Effect.fn("BucketBackups.backUpNow")((request?: BackupRequest) =>
          SubscriptionRef.get(progress).pipe(
            Effect.flatMap(({ running }) =>
              running === null ? Queue.offer(requests, request) : Effect.void,
            ),
            Effect.asVoid,
          ),
        ),
        keepBackingUp: projects.available.pipe(
          Effect.retry(Schedule.spaced("5 seconds")),
          Effect.orDie,
          Effect.andThen(Effect.raceFirst(Effect.forever(untilChanged), folderRuns.run)),
          Effect.provideContext(context),
        ),
      };
    }),
  ).pipe(
    Layer.provide([
      NodeServices.layer,
      NodeHttpClient.layerNodeHttp,
      Layer.succeed(HttpClient.TracerPropagationEnabled, false),
    ]),
  );
}
