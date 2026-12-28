import { Effect, Equal, Struct, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { BucketRejected } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  BackupSettings,
  type BackupPolicy,
  type BackupVolume,
  type BackupInput,
} from "@fleetfrog/protocol/domain/backup";

import { BackupEncryption } from "./backupEncryption.ts";
import { BackupStore, policyOf } from "./backupStore.ts";
import { BucketBackups } from "./bucketBackups.ts";

import type { RecordChange } from "../settings/changeSettings.ts";

export const changeBackups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BackupStore;
  const encryption = yield* BackupEncryption;
  const backups = yield* BucketBackups;

  return <R, E>(record: RecordChange<R, E>) => ({
    set: Effect.fn("Backups.checkBucket")(function* (input: BackupInput, preserveSchedule = false) {
      const current = yield* SubscriptionRef.get(store.settings);
      const mounted = yield* SubscriptionRef.get(store.folder);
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

      const savedPolicy = yield* SubscriptionRef.get(store.savedPolicy);
      const policy = current ? policyOf(current) : (mounted?.policy ?? savedPolicy);

      const settings = {
        ...input,
        ...(preserveSchedule ? policy : undefined),
        endpoint,
        secretAccessKey,
      };

      const addressing = yield* backups
        .find(settings)
        .pipe(Effect.mapError(({ message }) => new BucketRejected({ message })));

      return {
        save: store.save(
          { ...settings, addressing },
          Effect.fnUntraced(function* (previous) {
            if (
              !Equal.equals(previous, current) ||
              !Equal.equals(yield* store.readFolder, mounted) ||
              !Equal.equals(yield* store.readSavedPolicy, savedPolicy)
            ) {
              return yield* new BucketRejected({
                message:
                  "The backup settings changed while the bucket was checked. Review them and save again.",
              });
            }

            const fields = Struct.keys(BackupSettings.fields).filter(
              (field) => settings[field] !== (current?.[field] ?? null),
            );

            if (fields.length) {
              yield* record({ _tag: "BackupSettingsChanged", fields });
            }

            return undefined;
          }),
        ),
      };
    }),
    inspect: backups.inspect.pipe(
      Effect.mapError(({ message }) => new BucketRejected({ message })),
    ),
    folder: Effect.fnUntraced(function* (
      expected: Pick<BackupVolume, "identity" | "volume">,
      policy: BackupPolicy,
    ) {
      const drive = yield* backups.inspect.pipe(
        Effect.mapError(({ message }) => new BucketRejected({ message })),
      );

      if (drive.identity !== expected.identity || drive.volume !== expected.volume) {
        return yield* new BucketRejected({ message: "The drive changed. Check it again." });
      }

      return {
        save: store.setFolder(
          { drive, policy },
          Effect.gen(function* () {
            yield* record({ _tag: "BackupFolderChanged", enabled: true });
            const settings = yield* store.readFolder;
            const recipient = yield* encryption.readForUpdate;

            if (settings) {
              yield* sql.afterCommit(backups.backUpToFolder({ settings, recipient }));
            }
          }),
        ),
      };
    }),
    disableFolder: () =>
      store.setFolder(null, record({ _tag: "BackupFolderChanged", enabled: false })),
    schedule: (policy: BackupPolicy) =>
      store.schedule(policy, record({ _tag: "BackupScheduleChanged" })),
    turnOff: () =>
      store.save(null, (previous) =>
        previous === null ? Effect.void : record({ _tag: "BackupsTurnedOff" }),
      ),
    encrypt: (recipient: string | null) =>
      encryption.change(
        recipient,
        record({ _tag: "BackupEncryptionChanged", encrypted: recipient !== null }),
      ),
  });
});
