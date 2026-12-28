import { Effect, Redacted, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { BackupSettings } from "@fleetfrog/protocol/domain/backup";
import { GithubToken } from "@fleetfrog/protocol/domain/github";
import { NewSandboxConnection } from "@fleetfrog/protocol/domain/sandbox";
import { TailscaleClientSecret } from "@fleetfrog/protocol/domain/tailscale";

import { BackupEncryption } from "../backups/backupEncryption.ts";
import { BackupStore } from "../backups/backupStore.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { changeBackups } from "../backups/changeBackups.ts";
import { changeConnections } from "../connections/changeConnections.ts";
import { rejectSetting } from "./reviewSettings.ts";

import type {
  ApprovalInput,
  RequestedSetting,
} from "@fleetfrog/protocol/dashboard/settingApproval";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { RecordChange } from "../settings/changeSettings.ts";

const invalid = () => rejectSetting("Check the credential and its permissions, then try again.");

export const prepareSetting = Effect.gen(function* () {
  const connections = yield* changeConnections;
  const backupChanges = yield* changeBackups;
  const store = yield* BackupStore;
  const backups = yield* BucketBackups;
  const encryption = yield* BackupEncryption;
  const sql = yield* SqlClient.SqlClient;

  return Effect.fn("Approvals.prepareSetting")(function* (
    owner: UserId,
    change: RequestedSetting,
    input: ApprovalInput,
    record: RecordChange<never>,
  ) {
    const edit = connections(record);
    const backup = backupChanges(record);
    const secret = input.credential && Redacted.value(input.credential);

    switch (change._tag) {
      case "ConnectGithub": {
        const token = yield* Schema.decodeUnknownEffect(GithubToken)(secret).pipe(
          Effect.mapError(invalid),
        );

        return yield* edit.connectGithub(owner, change.input.owner, token);
      }

      case "ConnectTailscale": {
        const token = yield* Schema.decodeUnknownEffect(TailscaleClientSecret)(secret).pipe(
          Effect.mapError(invalid),
        );

        return yield* edit.connectTailscale(token);
      }

      case "ConnectSandboxes": {
        const { provider, key } = yield* Schema.decodeUnknownEffect(NewSandboxConnection)({
          provider: change.input.provider,
          key: secret,
        }).pipe(Effect.mapError(invalid));

        return yield* edit.connectSandboxes(provider, key);
      }

      case "DisconnectGithub":
        return { save: edit.disconnectGithub(change.input.disconnectOwner) };
      case "DisconnectTailscale":
        return { save: edit.disconnectTailscale() };
      case "DisconnectSandboxes":
        return { save: edit.disconnectSandboxes(change.input.disconnectProvider) };

      case "SetBackups": {
        const { replaceKeys, ...plan } = change.input;
        const saved = yield* SubscriptionRef.get(store.settings);

        if (
          !replaceKeys &&
          (!saved ||
            saved.endpoint !== new URL(plan.endpoint).origin ||
            saved.bucket !== plan.bucket ||
            saved.region !== plan.region)
        ) {
          return yield* rejectSetting(
            "The destination changed. Review the current settings and try again.",
          );
        }

        const accessKeyId = replaceKeys
          ? input.accessKeyId && Redacted.value(input.accessKeyId)
          : saved?.accessKeyId;

        const secretAccessKey = replaceKeys ? secret : saved?.secretAccessKey;

        const settings = yield* Schema.decodeUnknownEffect(BackupSettings)({
          ...plan,
          accessKeyId,
          secretAccessKey,
        }).pipe(Effect.mapError(invalid));

        return yield* backup.set(settings);
      }

      case "TurnOffBackups":
        return { save: backup.turnOff() };
      case "BackUpNow":
        return {
          save: Effect.gen(function* () {
            const settings = yield* store.readForUpdate;
            const recipient = yield* encryption.readForUpdate;

            if (settings) {
              yield* sql.afterCommit(backups.backUpNow({ settings, recipient }));
            }
          }),
        };
      case "ShowBackupKey":
        yield* encryption.key;

        return { save: Effect.void };
      case "SetBackupEncryption":
        if (change.input.encrypted && !input.recipient) {
          return yield* rejectSetting("Save the backup key first.");
        }

        return { save: backup.encrypt(change.input.encrypted ? (input.recipient ?? null) : null) };
      default:
        return change satisfies never;
    }
  });
});
