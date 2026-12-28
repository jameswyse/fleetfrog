import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer, Option, Schema, Semaphore, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { BackupKeyLost } from "@fleetfrog/protocol/dashboard/rpcs";

import { reloadSettings } from "../settings/storedSettings.ts";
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
    readonly readForUpdate: Effect.Effect<string | null, StorageError>;
    readonly recipient: SubscriptionRef.SubscriptionRef<string | null>;
    readonly key: Effect.Effect<AgeKey, BackupKeyLost>;
    readonly change: <E, R>(
      next: string | null,
      recordChange: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, BackupKeyLost | E | StorageError, R>;
  }
>()("fleetfrog/BackupEncryption") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const context = yield* Effect.context<FileSystem.FileSystem | HubConfig>();

      const read =
        sql`select backup_recipient as recipient from settings where id=1 for update`.pipe(
          Effect.flatMap(decodeRecipient),
          Effect.map(([stored]) => stored?.recipient ?? null),
        );

      const recipient = yield* SubscriptionRef.make(yield* read);

      const oneAtATime = yield* Semaphore.make(1);

      const saved = readBackupKey.pipe(Effect.orDie, Effect.provideContext(context));

      const create = createAgeKey.pipe(
        Effect.tap(saveBackupKey),
        Effect.orDie,
        Effect.provideContext(context),
      );

      const savedFor = (wanted: string) =>
        saved.pipe(
          Effect.map(Option.filter((found) => found.recipient === wanted)),
          Effect.flatMap(
            Option.match({
              onNone: () => new BackupKeyLost(),
              onSome: (found) => Effect.succeed(found),
            }),
          ),
        );

      const key = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(recipient);

        if (current !== null) {
          return yield* savedFor(current);
        }

        const existing = yield* saved;

        return Option.isSome(existing) ? existing.value : yield* create;
      }).pipe((effect) => oneAtATime.withPermit(effect));

      const change = Effect.fn("BackupEncryption.change")(
        <E, R>(next: string | null, recordChange: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;

            if (next === (yield* read)) {
              return;
            }

            if (next !== null) {
              yield* savedFor(next);
            }

            yield* sql`update settings set backup_recipient=${next} where id=1`;
            yield* recordChange;

            yield* sql.afterCommit(reloadSettings(recipient, read));
          }).pipe(sql.withTransaction),
        Effect.uninterruptible,
      );

      return { readForUpdate: read, recipient, key, change };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
}
