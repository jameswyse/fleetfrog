import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer, Option, Schema, Semaphore, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { BackupKeyLost } from "@fleetfrog/protocol/dashboard/rpcs";

import { createAgeKey, type AgeKey } from "./ageFiles.ts";
import { readBackupKey, saveBackupKey } from "./backupKeyFile.ts";

import type { FileSystem } from "effect";

import type { HubConfig } from "../hubConfig.ts";
import type { StorageError } from "../persistence/storageFailure.ts";

const decodeRecipient = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ recipient: Schema.NullOr(Schema.String) })),
);

export class BackupEncryption extends Context.Service<
  BackupEncryption,
  {
    readonly recipient: SubscriptionRef.SubscriptionRef<string | null>;
    readonly key: Effect.Effect<AgeKey, BackupKeyLost>;
    readonly change: <E, R>(
      encrypted: boolean,
      recordChange: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, BackupKeyLost | E | StorageError, R>;
  }
>()("fleetfrog/BackupEncryption") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const context = yield* Effect.context<FileSystem.FileSystem | HubConfig>();

      const [stored] =
        yield* sql`select backup_recipient as recipient from settings where id=1`.pipe(
          Effect.flatMap(decodeRecipient),
        );

      const recipient = yield* SubscriptionRef.make(stored?.recipient ?? null);

      const oneAtATime = yield* Semaphore.make(1);

      const keyFor = Effect.fnUntraced(
        function* (current: string | null) {
          const saved = yield* readBackupKey;

          if (Option.isSome(saved) && (current === null || saved.value.recipient === current)) {
            return saved.value;
          }

          if (current !== null) {
            return yield* new BackupKeyLost();
          }

          const created = yield* createAgeKey;
          yield* saveBackupKey(created);

          return created;
        },
        (effect) => oneAtATime.withPermit(effect),
        Effect.catchTag(["PlatformError", "AgeFailure"], Effect.die),
        Effect.provideContext(context),
      );

      const change = Effect.fn("BackupEncryption.change")(
        <E, R>(encrypted: boolean, recordChange: Effect.Effect<void, E, R>) =>
          SubscriptionRef.updateEffect(recipient, (current) =>
            Effect.gen(function* () {
              if (encrypted === (current !== null)) {
                return current;
              }

              const next = encrypted ? (yield* keyFor(current)).recipient : null;
              yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
              yield* sql`update settings set backup_recipient=${next} where id=1`;
              yield* recordChange;

              return next;
            }).pipe(sql.withTransaction),
          ),
        Effect.uninterruptible,
      );

      return {
        recipient,
        key: Effect.flatMap(SubscriptionRef.get(recipient), keyFor),
        change,
      };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
}
