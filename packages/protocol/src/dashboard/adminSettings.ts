import { Schema, Struct } from "effect";

import { AgentSetting } from "../domain/agentSettings.ts";
import { SessionCollection } from "../domain/fleet.ts";
import { MachineId } from "../domain/machine.ts";
import { MachineFeatures, MachinePurpose } from "../domain/machineFeature.ts";
import { plainText } from "../domain/plainText.ts";
import { DisplayName, Email, OidcSummary, Role, StorageAllowance, UserId } from "../domain/user.ts";

const yes = Schema.Literal(true);
const name = DisplayName.check(plainText);

const identity = {
  displayName: name,
  email: Email,
  storageAllowanceBytes: Schema.optionalKey(StorageAllowance),
};

const machine = { machineId: MachineId };
const target = { userId: UserId };

export const NewMachineSettings = Schema.Struct({
  purpose: Schema.NullOr(MachinePurpose),
  features: MachineFeatures,
});
export type NewMachineSettings = typeof NewMachineSettings.Type;

export const adminSettings = {
  CreateUser: { input: Schema.Struct({ ...identity, setPassword: Schema.Boolean }) },
  UpdateUser: {
    input: Schema.Struct({ ...target, ...identity, displayName: Schema.optionalKey(name) }),
  },
  DemoteUser: { input: Schema.Struct({ ...target, demote: yes }) },
  SetUserPassword: { input: Schema.Struct({ ...target, resetPassword: yes }) },
  UnlinkTailscale: { input: Schema.Struct({ ...target, unlinkTailscale: yes }) },
  DeleteUser: { input: Schema.Struct({ ...target, deleteUser: yes }) },
  EnableTailscale: { input: Schema.Struct({ enableTailscale: yes }) },
  EnablePasswords: { input: Schema.Struct({ enablePasswords: yes }) },
  DisableSignIn: {
    input: Schema.Struct({ disable: Schema.Literals(["passwords", "provider", "tailscale"]) }),
  },
  SetOidcSettings: {
    input: Schema.Struct({
      ...Struct.omit(OidcSummary.fields, ["adminGroup"]),
      providerName: name,
      clientId: OidcSummary.fields.clientId.check(plainText),
      requiredGroup: Schema.NullOr(Schema.Trim.check(plainText)),
      issuerUrl: OidcSummary.fields.issuerUrl.check(
        plainText,
        Schema.makeFilter((value) => {
          if (!URL.canParse(value)) {
            return false;
          }

          const url = new URL(value);

          return !url.username && !url.password && !url.search && !url.hash;
        }),
      ),
      replaceSecret: Schema.Boolean,
    }),
  },
  EnableGravatar: { input: Schema.Struct({ enableGravatar: yes }) },
  PairMachine: { input: NewMachineSettings },
  ReconnectMachine: { input: Schema.Struct({ ...machine, reconnect: yes }) },
  ChangeAgent: {
    input: Schema.Struct({ ...machine, revision: Schema.String, operation: AgentSetting }),
  },
  SetMachineSessions: { input: Schema.Struct({ ...machine, sessions: Schema.Boolean }) },
  SetSessionCollection: { input: Schema.Struct({ ...machine, ...SessionCollection.fields }) },
};

export const AdminSetting = Schema.TaggedUnion(adminSettings);
export type AdminSetting = typeof AdminSetting.Type;

export const ManagedUser = Schema.Struct({
  ...target,
  displayName: Schema.String,
  displayNameFromProvider: Schema.Boolean,
  email: Schema.String,
  role: Role,
  storageAllowanceBytes: Schema.optionalKey(StorageAllowance),
  hasPassword: Schema.Boolean,
  linkedToProvider: Schema.Boolean,
  linkedToTailscale: Schema.Boolean,
});

export const AdminReview = {
  transferFolders: Schema.optionalKey(Schema.Array(Schema.String)),
  user: Schema.optionalKey(ManagedUser),
  provider: Schema.optionalKey(Schema.NullOr(OidcSummary)),
  providerSignIn: Schema.optionalKey(Schema.Literals(["Enable", "Replace"])),
  host: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String,
      features: MachineFeatures,
      discoveryRoots: Schema.Array(Schema.String),
      sessionCollection: Schema.Array(SessionCollection),
    }),
  ),
};

export const AgentEndpoint = Schema.TaggedUnion({
  Url: { url: Schema.String },
  DashboardHost: { scheme: Schema.Literals(["wss", "ws"]), port: Schema.Int },
  Tailnet: { url: Schema.String },
});
export type AgentEndpoint = typeof AgentEndpoint.Type;

export const PairingDetails = Schema.Struct({
  hubVersion: Schema.String,
  certificateFingerprint: Schema.NullOr(Schema.String),
  postQuantumFingerprint: Schema.optionalKey(Schema.String),
  endpoint: AgentEndpoint,
  expiresAt: Schema.DateTimeUtc,
});
export type PairingDetails = typeof PairingDetails.Type;
