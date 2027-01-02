import {
  Schedule,
  Context,
  DateTime,
  Effect,
  Layer,
  Schema,
  Struct,
  SubscriptionRef,
  Equal,
} from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { BackupSettings, BackupPolicy, BackupVolume } from "@fleetfrog/protocol/domain/backup";
import { Count } from "@fleetfrog/protocol/domain/count";

import { JsonColumn } from "../persistence/database.ts";
import { isDatabaseUnavailable, type StorageError } from "../persistence/storageFailure.ts";
import { reloadSettings } from "../settings/storedSettings.ts";

export const StoredBackups = Schema.Struct({
  ...BackupSettings.fields,
  addressing: Schema.Literals(["path", "host"]),
});
export type StoredBackups = typeof StoredBackups.Type;

export const FolderSettings = Schema.Struct({ drive: BackupVolume, policy: BackupPolicy });
export type FolderSettings = typeof FolderSettings.Type;

export const policyOf = (settings: BackupPolicy) =>
  Struct.pick(settings, Struct.keys(BackupPolicy.fields));

const FolderJson = JsonColumn(FolderSettings);
const encodeFolder = Schema.encodeSync(FolderJson);

const PolicyJson = JsonColumn(BackupPolicy);
const encodePolicy = Schema.encodeSync(PolicyJson);

const decodePolicy = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ backup_policy_json: Schema.NullOr(PolicyJson) })),
);

const decodeFolder = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ backup_folder_json: Schema.NullOr(FolderJson) })),
);

const StoredJson = JsonColumn(StoredBackups);
const encodeStored = Schema.encodeSync(StoredJson);

const decodeSettings = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ backup_json: Schema.NullOr(StoredJson) })),
);

const BackupRun = Schema.Struct({
  key: Schema.String,
  startedAt: Schema.DateTimeUtcFromDate,
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  bytes: Schema.NullOr(Count),
  failure: Schema.NullOr(Schema.String),
  mayHaveUpload: Schema.Boolean,
});
export type BackupRun = typeof BackupRun.Type;

export const BackupCheck = Schema.Struct({
  at: Schema.DateTimeUtc,
  endpoint: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  recipient: Schema.NullOr(Schema.String),
});
export type BackupCheck = typeof BackupCheck.Type;

const CheckJson = JsonColumn(BackupCheck);
const encodeCheck = Schema.encodeSync(CheckJson);

const decodeCheck = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ check: Schema.NullOr(CheckJson) })),
);

const decodeKeys = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ key: Schema.String })));

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(BackupRun));

const holdsSameBackups = (previous: StoredBackups | null, next: StoredBackups | null) =>
  previous !== null &&
  next !== null &&
  previous.endpoint === next.endpoint &&
  previous.bucket === next.bucket &&
  previous.folder === next.folder;

export class BackupStore extends Context.Service<
  BackupStore,
  {
    readonly record: (
      saved: Effect.Effect<void, StorageError>,
    ) => Effect.Effect<void, StorageError>;
    readonly folder: SubscriptionRef.SubscriptionRef<FolderSettings | null>;
    readonly readFolder: Effect.Effect<FolderSettings | null, StorageError>;
    readonly savedPolicy: SubscriptionRef.SubscriptionRef<BackupPolicy | null>;
    readonly readSavedPolicy: Effect.Effect<BackupPolicy | null, StorageError>;
    readonly setFolder: <E, R>(
      next: FolderSettings | null,
      report: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, E | StorageError, R>;
    readonly schedule: <E, R>(
      policy: BackupPolicy,
      report: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, E | StorageError, R>;
    readonly readForUpdate: Effect.Effect<StoredBackups | null, StorageError>;
    readonly settings: SubscriptionRef.SubscriptionRef<StoredBackups | null>;
    readonly save: <E, R>(
      next: StoredBackups | null,
      recordChange: (previous: StoredBackups | null) => Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, E | StorageError, R>;
    readonly runs: Effect.Effect<ReadonlyArray<BackupRun>, StorageError>;
    readonly start: (key: string, at: DateTime.Utc) => Effect.Effect<void, StorageError>;
    readonly finish: (key: string, bytes: number) => Effect.Effect<void, StorageError>;
    readonly fail: (key: string, reason: string) => Effect.Effect<void, StorageError>;
    readonly forget: (key: string) => Effect.Effect<void, StorageError>;
    readonly unproven: Effect.Effect<ReadonlySet<string>, StorageError>;
    readonly forgetUnproven: (key: string) => Effect.Effect<void, StorageError>;
    readonly lastCheck: Effect.Effect<BackupCheck | null, StorageError>;
    readonly recordCheck: (check: BackupCheck | null) => Effect.Effect<void, StorageError>;
    readonly uploadCleared: (key: string) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/BackupStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const record = Effect.fn("BackupStore.record")((saved: Effect.Effect<void, StorageError>) =>
        saved.pipe(
          sql.withTransaction,
          Effect.retry({
            schedule: Schedule.spaced("5 seconds"),
            while: (error) => SqlError.isSqlError(error) && isDatabaseUnavailable(error),
          }),
        ),
      );

      const read = sql`select backup_json from settings where id=1 for update`.pipe(
        Effect.flatMap(decodeSettings),
        Effect.map(([stored]) => stored?.backup_json ?? null),
      );

      const settings = yield* SubscriptionRef.make(yield* read);

      const readFolder = sql`select backup_folder_json from settings where id=1 for update`.pipe(
        Effect.flatMap(decodeFolder),
        Effect.map(([stored]) => stored?.backup_folder_json ?? null),
      );

      const folder = yield* SubscriptionRef.make(yield* readFolder);

      const readSavedPolicy =
        sql`select backup_policy_json from settings where id=1 for update`.pipe(
          Effect.flatMap(decodePolicy),
          Effect.map(([stored]) => stored?.backup_policy_json ?? null),
        );

      const savedPolicy = yield* SubscriptionRef.make(yield* readSavedPolicy);

      const remember = Effect.fnUntraced(function* (policy: BackupPolicy) {
        yield* sql`update settings set backup_policy_json=${encodePolicy(policy)} where id=1`;
        yield* sql.afterCommit(reloadSettings(savedPolicy, readSavedPolicy));
      });

      const writeFolder = Effect.fnUntraced(function* (next: FolderSettings | null) {
        yield* sql`update settings set backup_folder_json=${next && encodeFolder(next)} where id=1`;
        yield* sql.afterCommit(reloadSettings(folder, readFolder));
      });

      const shareSchedule = Effect.fnUntraced(function* (policy: BackupPolicy) {
        const mounted = yield* readFolder;

        if (mounted && !Equal.equals(mounted.policy, policy)) {
          yield* writeFolder({ ...mounted, policy });
        }
      });

      const setFolder = Effect.fnUntraced(
        function* <E, R>(next: FolderSettings | null, report: Effect.Effect<void, E, R>) {
          yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
          const bucket = yield* read;
          const mounted = yield* readFolder;

          if (!next && !bucket && mounted) {
            yield* remember(mounted.policy);
          }

          const policy = bucket ? policyOf(bucket) : (mounted?.policy ?? (yield* readSavedPolicy));
          yield* writeFolder(next && policy ? { ...next, policy } : next);
          yield* report;
        },
        sql.withTransaction,
        Effect.uninterruptible,
      );

      const schedule = Effect.fnUntraced(
        function* <E, R>(policy: BackupPolicy, report: Effect.Effect<void, E, R>) {
          const bucket = yield* read;

          if (bucket) {
            yield* sql`update settings set backup_json=${encodeStored({ ...bucket, ...policy })} where id=1`;
            yield* sql.afterCommit(reloadSettings(settings, read));
          }

          yield* shareSchedule(policy);
          yield* report;
        },
        sql.withTransaction,
        Effect.uninterruptible,
      );

      const save = Effect.fn("BackupStore.save")(
        <E, R>(
          next: StoredBackups | null,
          recordChange: (previous: StoredBackups | null) => Effect.Effect<void, E, R>,
        ) =>
          Effect.gen(function* () {
            yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
            const previous = yield* read;
            yield* recordChange(previous);
            const encoded = next === null ? null : encodeStored(next);
            yield* sql`update settings set backup_json=${encoded} where id=1`;

            if (next) {
              yield* shareSchedule(policyOf(next));
            } else if (previous && !(yield* readFolder)) {
              yield* remember(policyOf(previous));
            }

            if (!holdsSameBackups(previous, next)) {
              yield* sql`delete from backup_runs`;
            }

            yield* sql.afterCommit(reloadSettings(settings, read));
          }).pipe(sql.withTransaction),
        Effect.uninterruptible,
      );

      return {
        record,
        folder,
        readFolder,
        savedPolicy,
        readSavedPolicy,
        setFolder,
        schedule,
        readForUpdate: read,
        settings,
        save,
        runs: sql`select key,started_at as "startedAt",ended_at as "endedAt",bytes::float8 as bytes,
            failure,may_have_upload as "mayHaveUpload"
          from backup_runs order by started_at desc`.pipe(Effect.flatMap(decodeRuns)),
        start: Effect.fn("BackupStore.start")(function* (key, at) {
          yield* sql`insert into backup_runs ${sql.insert({ key, started_at: DateTime.toDateUtc(at) })}`;
          yield* sql`insert into unproven_backups ${sql.insert({ key })}`;
        }, sql.withTransaction),
        finish: Effect.fn("BackupStore.finish")(function* (key, bytes) {
          yield* sql`update backup_runs
            set ended_at=clock_timestamp(),bytes=${bytes} where key=${key}`;
          yield* sql`delete from backup_runs where key<>${key} and not may_have_upload`;
          yield* sql`delete from unproven_backups where key=${key}`;
        }),
        fail: Effect.fn("BackupStore.fail")(function* (key, reason) {
          yield* sql`update backup_runs set ended_at=clock_timestamp(),failure=${reason}
            where key=${key}`;
        }),
        forget: Effect.fn("BackupStore.forget")(function* (key) {
          yield* sql`delete from backup_runs where key=${key}`;
        }),
        unproven: sql`select key from unproven_backups`.pipe(
          Effect.flatMap(decodeKeys),
          Effect.map((rows) => new Set(rows.map(({ key }) => key))),
        ),
        forgetUnproven: Effect.fn("BackupStore.forgetUnproven")(function* (key) {
          yield* sql`delete from unproven_backups where key=${key}`;
        }),
        lastCheck: sql`select backup_check_json as "check" from settings where id=1`.pipe(
          Effect.flatMap(decodeCheck),
          Effect.map(([stored]) => stored?.check ?? null),
        ),
        recordCheck: Effect.fn("BackupStore.recordCheck")(function* (check) {
          yield* sql`update settings set backup_check_json=${check && encodeCheck(check)} where id=1`;
        }),
        uploadCleared: Effect.fn("BackupStore.uploadCleared")(function* (key) {
          yield* sql`update backup_runs set may_have_upload=false where key=${key}`;
        }),
      };
    }),
  );
}
