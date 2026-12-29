import { randomUUID } from "node:crypto";

import { Effect, Redacted, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { AdminSetting } from "@fleetfrog/protocol/dashboard/adminSettings";
import { BackupSettings } from "@fleetfrog/protocol/domain/backup";
import { GithubToken } from "@fleetfrog/protocol/domain/github";
import { NewSandboxConnection } from "@fleetfrog/protocol/domain/sandbox";
import { TailscaleClientSecret } from "@fleetfrog/protocol/domain/tailscale";
import { Password, PasswordAttempt } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { preparePasswordChange } from "../auth/preparePasswordChange.ts";
import { UserStore } from "../auth/userStore.ts";
import { BackupEncryption } from "../backups/backupEncryption.ts";
import { BackupStore } from "../backups/backupStore.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { changeBackups } from "../backups/changeBackups.ts";
import { saveGrant, updateGrant, revokeGrant } from "../client/clientGrants.ts";
import { saveDirectoryChange } from "../client/projectActions.ts";
import { changeConnections } from "../connections/changeConnections.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { readAccount } from "../github/githubApi.ts";
import { moveSession } from "../history/manageHistory.ts";
import { closeProblem } from "../projects/projectProblems.ts";
import { manageRecord } from "../projects/projectRecords.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { prepareAdminSetting } from "./prepareAdminSetting.ts";
import { rejectSetting } from "./reviewSettings.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { ApprovalInput } from "@fleetfrog/protocol/dashboard/settingApproval";

import type { ProviderApproval } from "../auth/oidcSignIn.ts";
import type { Owner } from "../client/clientAuthenticationLive.ts";
import type { RecordChange } from "../settings/changeSettings.ts";

const invalid = () => rejectSetting("Check the credential and its permissions, then try again.");

export const prepareSetting = Effect.gen(function* () {
  const admin = yield* prepareAdminSetting;
  const preferences = yield* PreferencesStore;
  const users = yield* UserStore;
  const preparePassword = yield* preparePasswordChange;
  const notices = yield* ChangeNotices;
  const audit = yield* AuditLog;
  const connections = yield* changeConnections;
  const backupChanges = yield* changeBackups;
  const store = yield* BackupStore;
  const backups = yield* BucketBackups;
  const encryption = yield* BackupEncryption;
  const sql = yield* SqlClient.SqlClient;

  return Effect.fn("Approvals.prepareSetting")(function* (
    caller: Owner,
    findings: Extract<ApprovalFindings, { _tag: "ChangeSettings" }>,
    input: ApprovalInput,
    record: RecordChange<never>,
    approval: ProviderApproval,
  ) {
    const { owner } = caller;
    const { change } = findings;

    if (Schema.is(AdminSetting)(change)) {
      return yield* admin(caller, change, findings.login, input, record, approval);
    }

    const notify = (topic: "clients" | "preferences") =>
      sql.afterCommit(notices.publish(owner, [topic]));

    const edit = connections(record);
    const backup = backupChanges(record);
    const secret = input.credential && Redacted.value(input.credential);

    if (change._tag === "UpdateClient" || change._tag === "RevokeClient") {
      const client = findings.client;

      if (!client) {
        return yield* rejectSetting("Choose a connected client.");
      }

      const { id, revision } = client;

      const save =
        change._tag === "UpdateClient"
          ? updateGrant(caller, {
              _tag: "Update",
              id,
              revision,
              ...change.input,
              ...(change.input.label === client.label && { label: undefined }),
            })
          : revokeGrant(caller, { _tag: "Revoke", id, revision });

      return { save: save.pipe(Effect.andThen(notify("clients"))) };
    }

    switch (change._tag) {
      case "ChangePassword": {
        const current = input.currentPassword && Redacted.value(input.currentPassword);

        if (
          !caller.sessionHash ||
          !current ||
          !Schema.is(PasswordAttempt)(current) ||
          !Schema.is(Password)(secret)
        ) {
          return yield* rejectSetting(
            "Enter your current password and a new password of 8 to 256 characters.",
          );
        }

        const user = yield* users.find(owner);
        const by = yield* audit.person(owner);

        const { save } = yield* preparePassword(
          user,
          caller.sessionHash,
          current,
          secret,
          by
            ? record({ _tag: "AccountChanged", ...by, role: user.role, fields: ["Password"] })
            : Effect.void,
        );

        return { save };
      }

      case "LinkGithub": {
        const token = yield* Schema.decodeUnknownEffect(GithubToken)(secret).pipe(
          Effect.mapError(invalid),
        );

        const account = yield* readAccount(token).pipe(Effect.mapError(invalid));

        return { save: users.linkGithub(owner, account) };
      }

      case "UnlinkGithub":
        return { save: users.linkGithub(owner, null) };

      case "DismissProblem": {
        const found = findings.problemReview;

        if (!found) {
          return yield* rejectSetting("Choose an open problem.");
        }

        return {
          save: closeProblem({
            projectId: found.projectId,
            problem: change.input.problem,
            as: "dismissed",
            commandId: randomUUID(),
          }),
        };
      }

      case "ReopenProblem": {
        const found = findings.problemReview;

        if (!found?.closing) {
          return yield* rejectSetting("Choose a closed problem.");
        }

        return {
          save: manageRecord("delete", { projectId: found.projectId, recordId: found.closing }),
        };
      }

      case "MoveSession": {
        const found = findings.moveReview;

        if (!found) {
          return yield* rejectSetting("Choose a session and a project.");
        }

        return { save: moveSession(owner, { ...change.input, from: found.from }) };
      }

      case "DeleteProjectGroup":
        return {
          save: saveDirectoryChange(owner, {
            _tag: "DeleteGroup",
            groupId: change.input.deleteGroup,
          }),
        };

      case "ConfirmResult": {
        const result = findings.result;

        if (!result) {
          return yield* rejectSetting("Choose an unconfirmed result.");
        }

        return {
          save: manageRecord("confirm", {
            projectId: result.projectId,
            recordId: change.input.recordId,
          }),
        };
      }

      case "EnableLibraryScripts":
      case "ShowPersonalDetails":
        return {
          save: preferences
            .update(
              owner,
              change._tag === "EnableLibraryScripts"
                ? { libraryScripts: true }
                : { blurPersonal: false },
            )
            .pipe(Effect.andThen(notify("preferences"))),
        };

      case "CreateToken": {
        if (!input.tokenHash) {
          return yield* rejectSetting("Reload the page to create a token.");
        }

        return {
          save: saveGrant(caller, input.tokenHash, {
            _tag: "IssueGrant",
            id: randomUUID(),
            access: "read",
            ...change.input,
          }).pipe(Effect.andThen(notify("clients"))),
        };
      }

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

      case "SetBackupFolder": {
        const { volume, identity, ...policy } = change.input;

        return yield* backup.folder({ volume, identity }, policy);
      }

      case "DisableBackupFolder":
        return { save: backup.disableFolder() };
      case "SetBackupSchedule":
        return { save: backup.schedule(change.input) };
      case "BackUpToFolder":
        return {
          save: Effect.gen(function* () {
            const settings = yield* store.readFolder;
            const recipient = yield* encryption.readForUpdate;

            if (settings) {
              yield* sql.afterCommit(backups.backUpToFolder({ settings, recipient }));
            }
          }),
        };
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
