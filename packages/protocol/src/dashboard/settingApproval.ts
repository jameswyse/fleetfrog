import { Schema, SchemaTransformation, Struct } from "effect";

import { BackupSummary } from "../domain/backup.ts";
import { SandboxProvider } from "../domain/sandbox.ts";

const owner = Schema.String.check(
  Schema.isPattern(/^(?!github_pat_|gh[pousr]_)[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
).pipe(Schema.decode(SchemaTransformation.toLowerCase()), Schema.brand("GithubOwner"));

const provider = Schema.Struct({ provider: SandboxProvider });
const yes = Schema.Literal(true);

export const BackupPlan = BackupSummary.mapFields(Struct.omit(["accessKeyId"]));
export type BackupPlan = typeof BackupPlan.Type;

export const requestedSettings = {
  ConnectGithub: { input: Schema.Struct({ owner: Schema.NullOr(owner) }) },
  DisconnectGithub: { input: Schema.Struct({ disconnectOwner: owner }) },
  ConnectTailscale: { input: Schema.Struct({ connect: yes }) },
  DisconnectTailscale: { input: Schema.Struct({ disconnect: yes }) },
  ConnectSandboxes: { input: provider },
  DisconnectSandboxes: { input: Schema.Struct({ disconnectProvider: SandboxProvider }) },
  SetBackups: {
    input: Schema.Struct({
      ...BackupPlan.fields,
      replaceKeys: Schema.Boolean,
    }),
  },
  TurnOffBackups: { input: Schema.Struct({ turnOff: yes }) },
  BackUpNow: { input: Schema.Struct({ runNow: yes }) },
  ShowBackupKey: { input: Schema.Struct({ showKey: yes }) },
  SetBackupEncryption: { input: Schema.Struct({ encrypted: Schema.Boolean }) },
};

export const RequestedSetting = Schema.TaggedUnion(requestedSettings);
export type RequestedSetting = typeof RequestedSetting.Type;

export const SettingReview = {
  change: RequestedSetting,
  connected: Schema.Boolean,
  login: Schema.NullOr(Schema.String),
  ignored: Schema.Int,
  backups: Schema.NullOr(BackupPlan),
  encrypted: Schema.Boolean,
  changedSinceAsked: Schema.Boolean,
};

export const ApprovalFields = {
  credential: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  accessKeyId: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  recipient: Schema.optionalKey(Schema.String),
};

export const ApprovalInput = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
  ...ApprovalFields,
});
export type ApprovalInput = typeof ApprovalInput.Type;
