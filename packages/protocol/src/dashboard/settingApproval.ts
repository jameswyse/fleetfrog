import { Schema, SchemaTransformation, Struct } from "effect";

import { BackupPolicy, BackupVolume, BackupSummary } from "../domain/backup.ts";
import { SessionId } from "../domain/history.ts";
import { PreferencesPatch } from "../domain/preferences.ts";
import { SandboxProvider } from "../domain/sandbox.ts";
import { Id } from "../projects/projectFields.ts";
import { adminSettings, AdminReview } from "./adminSettings.ts";
import { ClientGrant, ClientLabel, ProjectSelection } from "./clientGrants.ts";

const owner = Schema.String.check(
  Schema.isPattern(/^(?!github_pat_|gh[pousr]_)[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
).pipe(Schema.decode(SchemaTransformation.toLowerCase()), Schema.brand("GithubOwner"));

const provider = Schema.Struct({ provider: SandboxProvider });
const yes = Schema.Literal(true);

export const BackupPlan = BackupSummary.mapFields(Struct.omit(["accessKeyId"]));
export type BackupPlan = typeof BackupPlan.Type;

const access = {
  label: ClientLabel.check(
    Schema.isPattern(
      /^(?!.*(?:github_pat_|gh[pousr]_|[A-Za-z0-9_-]{43}))[^\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+$/u,
    ),
  ),
  projects: ProjectSelection,
  settingsWrite: Schema.Boolean,
  fleetActions: Schema.Boolean,
};

export const projectSettings = {
  DismissProblem: { input: Schema.Struct({ problem: Id, dismiss: yes }) },
  ReopenProblem: { input: Schema.Struct({ problem: Id, reopen: yes }) },
  DeleteProjectGroup: { input: Schema.Struct({ deleteGroup: Id }) },
  MoveSession: { input: Schema.Struct({ session: SessionId, project: Id }) },
};

export const ProjectSetting = Schema.TaggedUnion(projectSettings);
export type ProjectSetting = typeof ProjectSetting.Type;

export const personalSettings = {
  ...projectSettings,
  CreateToken: { input: Schema.Struct(access) },
  UpdateClient: {
    input: Schema.Struct({
      clientId: Id,
      ...access,
      label: Schema.optionalKey(access.label),
      historyRead: Schema.Boolean,
    }),
  },
  RevokeClient: { input: Schema.Struct({ clientId: Id }) },
  ChangePassword: { input: Schema.Struct({ change: yes }) },
  LinkGithub: { input: Schema.Struct({ link: yes }) },
  UnlinkGithub: { input: Schema.Struct({ unlink: yes }) },
  ConfirmResult: { input: Schema.Struct({ recordId: Id }) },
  ShowPersonalDetails: { input: Schema.Struct({ show: yes }) },
  EnableLibraryScripts: { input: Schema.Struct({ enable: yes }) },
};

export const PersonalSetting = Schema.TaggedUnion(personalSettings);
export type PersonalSetting = typeof PersonalSetting.Type;

const preference = Struct.map(PreferencesPatch.fields, Schema.toType);
const nonEmpty = Schema.isMinProperties(1);

export const DisplayChange = Schema.Struct({
  colorScheme: preference.colorScheme,
  fahrenheit: preference.fahrenheit,
  blurPersonal: Schema.optionalKey(yes),
  libraryScripts: Schema.optionalKey(Schema.Literal(false)),
  fleet: preference.fleet.check(nonEmpty),
  projects: preference.projects.check(nonEmpty),
  sessions: preference.sessions.check(nonEmpty),
  library: preference.library.check(nonEmpty),
  localWork: preference.localWork.check(nonEmpty),
  pullRequests: preference.pullRequests.check(nonEmpty),
  usage: preference.usage.check(nonEmpty),
}).check(nonEmpty);

export const ClientAccess = ClientGrant.mapFields(Struct.omit(["lastUsedAt"]));

export const ResultClaim = Schema.Struct({
  projectId: Id,
  project: Schema.String,
  title: Schema.String,
  explanation: Schema.NullOr(Schema.String),
  item: Schema.NullOr(Id),
  version: Schema.NullOr(Schema.Int),
});

export const requestedSettings = {
  ...personalSettings,
  ...adminSettings,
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
  SetBackupFolder: {
    input: Schema.Struct({
      ...BackupPolicy.fields,
      volume: BackupVolume.fields.volume,
      identity: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  },
  DisableBackupFolder: { input: Schema.Struct({ disableFolder: yes }) },
  BackUpToFolder: { input: Schema.Struct({ runFolder: yes }) },
  SetBackupSchedule: { input: BackupPolicy },
  TurnOffBackups: { input: Schema.Struct({ turnOff: yes }) },
  BackUpNow: { input: Schema.Struct({ runNow: yes }) },
  ShowBackupKey: { input: Schema.Struct({ showKey: yes }) },
  SetBackupEncryption: { input: Schema.Struct({ encrypted: Schema.Boolean }) },
};

export const RequestedSetting = Schema.TaggedUnion(requestedSettings);
export type RequestedSetting = typeof RequestedSetting.Type;

export const SettingReview = {
  ...AdminReview,
  change: RequestedSetting,
  connected: Schema.Boolean,
  login: Schema.NullOr(Schema.String),
  ignored: Schema.Int,
  backups: Schema.NullOr(BackupPlan),
  savedPolicy: Schema.optionalKey(BackupPolicy),
  mounted: Schema.optionalKey(Schema.Struct({ drive: BackupVolume, policy: BackupPolicy })),
  encrypted: Schema.Boolean,
  requesterHint: Schema.optionalKey(Schema.String),
  clientHint: Schema.optionalKey(Schema.String),
  client: Schema.optionalKey(ClientAccess),
  projectNames: Schema.optionalKey(Schema.Record(Id, Schema.String)),
  result: Schema.optionalKey(ResultClaim),
  problemReview: Schema.optionalKey(
    Schema.Struct({
      projectId: Id,
      project: Schema.String,
      title: Schema.String,
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      workaround: Schema.optionalKey(Schema.NullOr(Schema.String)),
      reports: Schema.Int,
      closing: Schema.NullOr(Id),
      note: Schema.NullOr(Schema.String),
    }),
  ),
  groupReview: Schema.optionalKey(Schema.Struct({ name: Schema.String, members: Schema.Int })),
  moveReview: Schema.optionalKey(
    Schema.Struct({
      title: Schema.String,
      earlier: Schema.Boolean,
      from: Schema.NullOr(Id),
      source: Schema.NullOr(Schema.String),
      destination: Schema.String,
      copies: Schema.Int,
      subagents: Schema.Int,
    }),
  ),
  changedSinceAsked: Schema.Boolean,
};

export const ApprovalFields = {
  currentPassword: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  tokenHash: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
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
