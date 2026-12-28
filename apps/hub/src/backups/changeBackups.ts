import { Effect, Equal, Struct, SubscriptionRef } from "effect";

import { BucketRejected } from "@fleetfrog/protocol/dashboard/rpcs";
import { BackupSettings, type BackupInput } from "@fleetfrog/protocol/domain/backup";

import { BackupEncryption } from "./backupEncryption.ts";
import { BackupStore } from "./backupStore.ts";
import { BucketBackups } from "./bucketBackups.ts";

import type { RecordChange } from "../settings/changeSettings.ts";

export const changeBackups = Effect.gen(function* () {
  const store = yield* BackupStore;
  const encryption = yield* BackupEncryption;
  const backups = yield* BucketBackups;

  return <R, E>(record: RecordChange<R, E>) => ({
    set: Effect.fn("Backups.checkBucket")(function* (input: BackupInput) {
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

      return {
        save: store.save(
          { ...settings, addressing },
          Effect.fnUntraced(function* (previous) {
            if (!Equal.equals(previous, current)) {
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
