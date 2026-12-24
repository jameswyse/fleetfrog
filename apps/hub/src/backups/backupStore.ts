import { Context, DateTime, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { BackupSettings } from "@fleetfrog/protocol/domain/backup";
import { Count } from "@fleetfrog/protocol/domain/count";

import { JsonColumn } from "../persistence/database.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const StoredBackups = Schema.Struct({
  ...BackupSettings.fields,
  addressing: Schema.Literals(["path", "host"]),
});
export type StoredBackups = typeof StoredBackups.Type;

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
    readonly settings: SubscriptionRef.SubscriptionRef<StoredBackups | null>;
    readonly save: <R>(
      next: StoredBackups | null,
      recordChange: (previous: StoredBackups | null) => Effect.Effect<void, StorageError, R>,
    ) => Effect.Effect<void, StorageError, R>;
    readonly runs: Effect.Effect<ReadonlyArray<BackupRun>, StorageError>;
    readonly start: (key: string, at: DateTime.Utc) => Effect.Effect<void, StorageError>;
    readonly finish: (key: string, bytes: number) => Effect.Effect<void, StorageError>;
    readonly fail: (key: string, reason: string) => Effect.Effect<void, StorageError>;
    readonly forget: (key: string) => Effect.Effect<void, StorageError>;
    readonly uploadCleared: (key: string) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/BackupStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = sql`select backup_json from settings where id=1 for update`.pipe(
        Effect.flatMap(decodeSettings),
        Effect.map(([stored]) => stored?.backup_json ?? null),
      );

      const settings = yield* SubscriptionRef.make(yield* read);

      const save = Effect.fn("BackupStore.save")(
        <R>(
          next: StoredBackups | null,
          recordChange: (previous: StoredBackups | null) => Effect.Effect<void, StorageError, R>,
        ) =>
          SubscriptionRef.updateEffect(settings, () =>
            Effect.gen(function* () {
              yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
              const previous = yield* read;
              const encoded = next === null ? null : encodeStored(next);
              yield* sql`update settings set backup_json=${encoded} where id=1`;

              if (!holdsSameBackups(previous, next)) {
                yield* sql`delete from backup_runs`;
              }

              yield* recordChange(previous);

              return next;
            }).pipe(sql.withTransaction),
          ),
        Effect.uninterruptible,
      );

      return {
        settings,
        save,
        runs: sql`select key,started_at as "startedAt",ended_at as "endedAt",bytes::float8 as bytes,
            failure,may_have_upload as "mayHaveUpload"
          from backup_runs order by started_at desc`.pipe(Effect.flatMap(decodeRuns)),
        start: Effect.fn("BackupStore.start")(function* (key, at) {
          yield* sql`insert into backup_runs ${sql.insert({ key, started_at: DateTime.toDateUtc(at) })}`;
        }),
        finish: Effect.fn("BackupStore.finish")(function* (key, bytes) {
          yield* sql`update backup_runs
            set ended_at=clock_timestamp(),bytes=${bytes},may_have_upload=false where key=${key}`;
          yield* sql`delete from backup_runs where key<>${key} and not may_have_upload`;
        }),
        fail: Effect.fn("BackupStore.fail")(function* (key, reason) {
          yield* sql`update backup_runs set ended_at=clock_timestamp(),failure=${reason}
            where key=${key}`;
        }),
        forget: Effect.fn("BackupStore.forget")(function* (key) {
          yield* sql`delete from backup_runs where key=${key}`;
        }),
        uploadCleared: Effect.fn("BackupStore.uploadCleared")(function* (key) {
          yield* sql`update backup_runs set may_have_upload=false where key=${key}`;
        }),
      };
    }),
  );
}
