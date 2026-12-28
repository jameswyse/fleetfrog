import { Effect } from "effect";

import { BackupRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { adminChange } from "../dashboard/adminChange.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { BackupEncryption } from "./backupEncryption.ts";
import { BucketBackups } from "./bucketBackups.ts";
import { changeBackups } from "./changeBackups.ts";

export const BackupHandlers = BackupRpcs.toLayer(
  Effect.gen(function* () {
    const encryption = yield* BackupEncryption;
    const backups = yield* BucketBackups;
    const audit = yield* AuditLog;
    const change = yield* changeBackups;
    const record = yield* adminChange;

    return {
      WatchBackups: () => backups.watch,
      SetBackups: ({ settings, preserveSchedule }, { headers }) =>
        change(record(headers))
          .set(settings, preserveSchedule)
          .pipe(
            Effect.flatMap(({ save }) => save),
            rpcStorage,
          ),
      InspectBackupFolder: (_, { headers }) => change(record(headers)).inspect,
      SetBackupFolder: ({ drive, policy }, { headers }) =>
        change(record(headers))
          .folder(drive, policy)
          .pipe(
            Effect.flatMap(({ save }) => save),
            rpcStorage,
          ),
      DisableBackupFolder: (_, { headers }) =>
        change(record(headers)).disableFolder().pipe(rpcStorage),
      SetBackupSchedule: ({ policy }, { headers }) =>
        change(record(headers)).schedule(policy).pipe(rpcStorage),
      BackUpToFolder: () => backups.backUpToFolder(),
      TurnOffBackups: (_, { headers }) => change(record(headers)).turnOff().pipe(rpcStorage),
      BackUpNow: () => backups.backUpNow(),
      ShowBackupKey: () =>
        Effect.gen(function* () {
          const key = yield* encryption.key;
          yield* audit.record({ _tag: "BackupKeyShown" }, yield* dashboardActor);

          return key;
        }).pipe(rpcStorage),
      SetBackupEncryption: ({ recipient }, { headers }) =>
        change(record(headers)).encrypt(recipient).pipe(rpcStorage),
    };
  }),
);
