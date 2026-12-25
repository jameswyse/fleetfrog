import { Effect, Equal, Struct, SubscriptionRef } from "effect";

import {
  BackupRpcs,
  BucketRejected,
  Forbidden,
  isSignedInAdmin,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { BackupSettings } from "@fleetfrog/protocol/domain/backup";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { BackupEncryption } from "./backupEncryption.ts";
import { BackupStore } from "./backupStore.ts";
import { BucketBackups } from "./bucketBackups.ts";

export const BackupHandlers = BackupRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* BackupStore;
    const encryption = yield* BackupEncryption;
    const backups = yield* BucketBackups;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;

    return {
      WatchBackups: () => backups.watch,
      SetBackups: ({ settings: input }, { headers }) =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(store.settings);
          const endpoint = new URL(input.endpoint).origin;

          const saved =
            current?.endpoint === endpoint && current.accessKeyId === input.accessKeyId
              ? current.secretAccessKey
              : null;

          const secretAccessKey = input.secretAccessKey ?? saved;

          if (secretAccessKey === null) {
            return yield* new BucketRejected({
              message:
                current === null
                  ? "Enter the secret access key."
                  : "Enter the secret access key again, since the endpoint or access key ID changed.",
            });
          }

          const settings = { ...input, endpoint, secretAccessKey };

          const addressing = yield* backups
            .find(settings)
            .pipe(Effect.mapError(({ message }) => new BucketRejected({ message })));

          return yield* store.save(
            { ...settings, addressing },
            Effect.fnUntraced(function* (previous) {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              if (!Equal.equals(previous, current)) {
                return yield* new BucketRejected({
                  message:
                    "The backup settings changed while the bucket was checked. Review them and save again.",
                });
              }

              const fields = Struct.keys(BackupSettings.fields).filter(
                (field) => settings[field] !== (current?.[field] ?? null),
              );

              return yield* fields.length === 0
                ? Effect.void
                : Effect.flatMap(dashboardActor, (actor) =>
                    audit.record({ _tag: "BackupSettingsChanged", fields }, actor),
                  );
            }),
          );
        }).pipe(rpcStorage),
      TurnOffBackups: () =>
        store
          .save(
            null,
            Effect.fnUntraced(function* (previous) {
              if (previous !== null) {
                yield* audit.record({ _tag: "BackupsTurnedOff" }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
      BackUpNow: () => backups.backUpNow,
      ShowBackupKey: () =>
        Effect.gen(function* () {
          const key = yield* encryption.key;
          yield* audit.record({ _tag: "BackupKeyShown" }, yield* dashboardActor);

          return key;
        }).pipe(rpcStorage),
      SetBackupEncryption: ({ recipient }) =>
        encryption
          .change(
            recipient,
            Effect.flatMap(dashboardActor, (actor) =>
              audit.record(
                { _tag: "BackupEncryptionChanged", encrypted: recipient !== null },
                actor,
              ),
            ),
          )
          .pipe(rpcStorage),
    };
  }),
);
