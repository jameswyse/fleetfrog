import { createHash } from "node:crypto";

import { Schema, Struct } from "effect";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import {
  DirectoryChange,
  DirectoryGroup,
  DirectoryIcon,
} from "@fleetfrog/protocol/dashboard/projectDirectory";
import { machineInputs } from "@fleetfrog/protocol/dashboard/rpcs";
import { requestedSettings, DisplayChange } from "@fleetfrog/protocol/dashboard/settingApproval";
import { AlertDismissal, AlertSwitch } from "@fleetfrog/protocol/domain/alert";
import { AutomationPatch } from "@fleetfrog/protocol/domain/automation";
import { CleanupChange } from "@fleetfrog/protocol/domain/cleanup";
import { IgnoredGithubOwnerChange } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId, MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";
import {
  PriceChange,
  listedPrice,
  undatedModel,
  type SetPrices,
} from "@fleetfrog/protocol/domain/modelPrices";
import { PollingPatch } from "@fleetfrog/protocol/domain/polling";
import { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import {
  RunnerPriceChange,
  RunnerType,
  runnerRates,
  sameRunner,
  type RunnerPrices,
} from "@fleetfrog/protocol/domain/runnerPrices";
import { isStorableText } from "@fleetfrog/protocol/domain/storableText";
import { IgnoredTailscaleDeviceChange } from "@fleetfrog/protocol/domain/tailscale";
import { TraceSettings } from "@fleetfrog/protocol/domain/tracing";
import { LibrarySettings } from "@fleetfrog/protocol/library/libraryItem";
import { ProjectProblem } from "@fleetfrog/protocol/projects";

const unique = (items: readonly string[]) => new Set(items).size === items.length;

export function layoutProblem({ groups, pinned, hidden, collapsed }: RepositoryLayout) {
  if (!unique(groups.map(({ id }) => id))) {
    return "Give each repo group a different ID.";
  }

  if (!unique(groups.map(({ name }) => name.toLowerCase()))) {
    return "Give each repo group a different name.";
  }

  if (!unique(groups.flatMap(({ repositories }) => repositories))) {
    return "List each repo only once across all groups.";
  }

  if (!unique(pinned)) {
    return "List each repo only once in pinned.";
  }

  if (hidden && !unique(hidden)) {
    return "List each repo only once in hidden.";
  }

  if (!unique(collapsed)) {
    return "List each entry only once in collapsed.";
  }

  return undefined;
}

const AutomationChange = Schema.Struct({
  ...AutomationPatch.fields,
  reason: Schema.optionalKey(AskingReason),
}).check(
  Schema.makeFilter(
    ({ updateAgents, emptyTrashDays }) =>
      updateAgents !== undefined ||
      emptyTrashDays !== undefined ||
      "must set updateAgents or emptyTrashDays",
  ),
);

export const SettingAction = Schema.TaggedUnion({
  ...requestedSettings,
  EditProblem: {
    input: Schema.Struct({
      problem: ProjectProblem.fields.problemId,
      title: Schema.Trim.check(Schema.isMinLength(1), isStorableText),
      description: ProjectProblem.fields.description,
      workaround: ProjectProblem.fields.workaround,
    }),
  },
  SeparateProblem: {
    input: Schema.Struct({
      problem: ProjectProblem.fields.problemId,
      duplicate: ProjectProblem.fields.problemId,
    }),
  },
  SaveProjectGroup: {
    input: Schema.Struct({
      group: Schema.Struct({ ...DirectoryGroup.fields, icon: Schema.optionalKey(DirectoryIcon) }),
      projects: DirectoryChange.cases.SaveGroup.fields.projects,
    }),
  },
  ArrangeProjectGroups: {
    input: DirectoryChange.cases.ArrangeGroups.mapFields(Struct.omit(["_tag"])),
  },
  SetProjectAppearance: {
    input: DirectoryChange.cases.SetAppearance.mapFields(({ _tag, ...fields }) => ({
      ...fields,
      icon: Schema.optionalKey(DirectoryIcon),
    })),
  },
  DisableGravatar: { input: Schema.Struct({ disableGravatar: Schema.Literal(true) }) },
  SetProviderIcon: {
    input: Schema.Struct({
      providerIcon: Schema.NullOr(
        Schema.String.check(Schema.isMaxLength(349528), Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/)),
      ),
    }),
  },
  SetDisplay: { input: DisplayChange },
  PlaceSandboxes: { input: Schema.Struct({ before: Schema.NullOr(MachineGroupId) }) },
  UpdatePolling: { input: PollingPatch },
  UpdatePrice: { input: PriceChange },
  UpdateRunnerPrice: { input: RunnerPriceChange },
  UpdateCleanup: { input: CleanupChange },
  SetTracing: { input: TraceSettings },
  UpdateAutomation: { input: AutomationChange },
  SetLibrarySettings: { input: LibrarySettings },
  SetRepositoryLayout: { input: RepositoryLayout },
  ChangeIgnoredGithubOwners: { input: IgnoredGithubOwnerChange },
  ChangeIgnoredTailscaleDevices: { input: IgnoredTailscaleDeviceChange },
  DismissAlert: { input: AlertDismissal },
  SwitchAlert: { input: AlertSwitch },
  RenameMachine: { input: machineInputs.RenameMachine },
  SetMachineIcon: { input: machineInputs.SetMachineIcon },
  SetMachinePurpose: { input: machineInputs.SetMachinePurpose },
  SetMachineLinks: { input: machineInputs.SetMachineLinks },
  SetMachineSshName: { input: machineInputs.SetMachineSshName },
  SetMachineFleetStats: { input: machineInputs.SetMachineFleetStats },
  SetMachineDiskFigure: { input: machineInputs.SetMachineDiskFigure },
  SetMachineGroup: { input: machineInputs.SetMachineGroup },
  SetArchiveFolder: {
    input: Schema.Struct({
      machineId: MachineId,
      archiveFolder: Schema.NullOr(Schema.NonEmptyString),
    }),
  },
  SetMachineRepos: { input: Schema.Struct({ machineId: MachineId, repos: Schema.Boolean }) },
  SetMenuBar: { input: Schema.Struct({ machineId: MachineId, menuBar: Schema.Boolean }) },
  SaveMachineGroup: {
    input: Schema.Struct({
      ...machineInputs.SaveMachineGroup.fields,
      group: Schema.Struct({ ...MachineGroup.fields, icon: Schema.optionalKey(DirectoryIcon) }),
    }),
  },
  ArrangeMachineGroups: { input: machineInputs.ArrangeMachineGroups },
  DeleteMachineGroup: { input: machineInputs.DeleteMachineGroup },
});
export type SettingAction = typeof SettingAction.Type;

export const areaOf = {
  CreateUser: "users",
  UpdateUser: "users",
  DemoteUser: "users",
  SetUserPassword: "users",
  UnlinkTailscale: "users",
  DeleteUser: "users",
  EnableTailscale: "sign-in",
  EnablePasswords: "sign-in",
  DisableSignIn: "sign-in",
  SetOidcSettings: "sign-in",
  SetProviderIcon: "sign-in",
  EnableGravatar: "sign-in",
  DisableGravatar: "sign-in",
  PairMachine: "pairing",
  ReconnectMachine: "machines",
  ChangeAgent: "machines",
  SetMachineSessions: "machines",
  SetSessionCollection: "machines",
  CreateToken: "clients",
  UpdateClient: "clients",
  RevokeClient: "clients",
  ChangePassword: "account",
  LinkGithub: "account",
  UnlinkGithub: "account",
  SetDisplay: "preferences",
  ShowPersonalDetails: "preferences",
  EnableLibraryScripts: "preferences",
  EditProblem: "problem",
  SeparateProblem: "problem",
  DismissProblem: "problem",
  ReopenProblem: "problem",
  SaveProjectGroup: "project-groups",
  ArrangeProjectGroups: "project-groups",
  SetProjectAppearance: "project-groups",
  DeleteProjectGroup: "project-groups",
  MoveSession: "move-session",
  ConnectGithub: "github",
  DisconnectGithub: "github",
  ConnectTailscale: "tailscale",
  DisconnectTailscale: "tailscale",
  ConnectSandboxes: "sandboxes",
  DisconnectSandboxes: "sandboxes",
  PlaceSandboxes: "sandboxes",
  SetBackupFolder: "backups",
  DisableBackupFolder: "backups",
  BackUpToFolder: "backups",
  SetBackupSchedule: "backups",
  SetBackups: "backups",
  TurnOffBackups: "backups",
  BackUpNow: "backups",
  SetBackupEncryption: "backups",
  ShowBackupKey: "backups",
  UpdatePolling: "scanning",
  UpdatePrice: "prices",
  UpdateRunnerPrice: "prices",
  UpdateCleanup: "cleanup",
  SetTracing: "tracing",
  UpdateAutomation: "automation",
  SetLibrarySettings: "library",
  SetRepositoryLayout: "repos",
  ChangeIgnoredGithubOwners: "github",
  ChangeIgnoredTailscaleDevices: "tailscale",
  DismissAlert: "alerts",
  SwitchAlert: "alerts",
  RenameMachine: "machines",
  SetMachineIcon: "machines",
  SetMachinePurpose: "machines",
  SetMachineLinks: "machines",
  SetMachineSshName: "machines",
  SetMachineFleetStats: "machines",
  SetMachineDiskFigure: "machines",
  SetMachineGroup: "machines",
  SetArchiveFolder: "machines",
  SetMachineRepos: "machines",
  SetMenuBar: "machines",
  SaveMachineGroup: "machine-groups",
  ArrangeMachineGroups: "machine-groups",
  DeleteMachineGroup: "machine-groups",
} as const satisfies Record<SettingAction["_tag"], string>;

export type Area = (typeof areaOf)[SettingAction["_tag"]] | "about" | "updates";
export const areas: readonly Area[] = ["about", "updates", ...new Set(Object.values(areaOf))];

const help: Record<Area, string> = {
  about:
    "Facts about this FleetFrog hub, for someone running it or reporting a problem. You can't change them here. newerVersion is null when the hub knows of no newer release. Only admins see it, installedAt, people and the database.",
  users:
    "Use a userId from users. UpdateUser preserves the role. For CreateUser and UpdateUser, set storageAllowanceBytes to a whole number of Library bytes or null for unlimited. Omit it to keep the current allowance. To change an admin’s email or grant admin access, give the person the manage link. Omit displayName to keep the current name, including when displayNameFromProvider is true. For CreateUser, set setPassword to true when passwords is true. A person enters passwords on the approval page. Never send a password.",
  "sign-in":
    "Use SetOidcSettings with all public fields. Replace the secret when the issuer or client ID changes. The admin enters it on the approval page. Never send a secret. For OpenID Connect, the admin signs in through the provider from the approval page before access changes take effect. For EnableTailscale, open the approval link through Tailscale Serve. Only people can set an admin group. Use base64 for providerIcon, or null to reset it.",
  pairing:
    "Ask whether to send coding sessions to the hub before requesting a pairing code. Set features.sessions to their answer (true or false). Give features.repositories and a purpose or null. Only the person approving gets the command. To reconnect a machine, use machines with its ID.",
  clients:
    "Use current.clients[].id as clientId. current.requester is your ID. Supply the complete permissions. Omit label unless creating or renaming a client. You cannot change whether a client can edit projects. Project editors, settings and fleet access require all projects. A new token is read-only and cannot read sessions until edited. Only your person can approve access, copy a token or finish a client sign-in in the browser. Never send tokens or sign-in codes.",
  account:
    "Ask your person to change their password or set or remove their GitHub username on the approval page. Never ask for a password or token. To link or relink a sign-in provider or link Tailscale, give them the profile link and ask them to choose Link under Linked accounts.",
  preferences:
    "For SetDisplay send only changed fields. Arrays replace the whole list. Give columnOrder in full or [] for default order. Use pullRequests.groupByRepo to group open pull requests by repo. Usage defaults to month, project, all columns and cost (tokens if unavailable). Set usage.sort to null for highest amount first or newest day first when grouped by day. Showing personal details or allowing Library scripts needs approval.",
  problem:
    "Use the problem ID as target. EditProblem changes the title (80 characters), description and workaround without reporting again. Keep an existing long title unchanged or shorten it. Omit description to keep it. Use null to clear description or workaround. For an open problem, SeparateProblem takes a merged duplicate ID. Dismissing or reopening needs your person's approval.",
  "project-groups":
    "Use a new lowercase UUID for a new group. SaveProjectGroup replaces its full membership. SetProjectAppearance takes the project's current revision (0 if absent) and groupId (null for none). For either action omit icon to keep it, use null to clear it or give a Lucide name such as tree-pine, logo:docker, device:mac-mini or a 64×64 PNG data URL. Find names with actions-list, area icons, and a search term as target. Deleting a group needs approval and keeps its projects.",
  "move-session":
    "Give a session ID as target and a destination project ID as project. Your person approves moving the conversation, copies and subagents.",
  scanning: "Set only the intervals to change, in seconds.",
  prices:
    "Model prices are in USD per million tokens and apply to past sessions too. Give a model as target to read and edit just that model. Omit target for all overrides and runners. You can edit existing overrides but cannot add one for a listed model. GitHub Actions runner prices are in USD per minute. Use BuiltIn for a runner type or Label for a custom label. Set price to null to reset an override or remove a custom label.",
  cleanup: "Ignore a branch when looking for branches to clean up, or stop ignoring it.",
  tracing:
    "Set enabled to send request, job and query timings only to the configured destination. The hub leaves out query text and session contents. Only the installation can change the destination or viewer.",
  automation:
    "Set only fields to change. emptyTrashDays is how long a copy stays in the Trash before FleetFrog deletes it for good, or null to keep it until someone empties the Trash. Setting it to null or a longer time applies now. Starting it or choosing a shorter time asks your person to approve it on a page that lists the copies that would go first. Ask for that on its own, with a short reason for them to read, without secrets.",
  updates:
    "Each read asks fleetfrog.dev for the latest version. newerVersion is null when the hub is up to date. Your person updates the hub on the machine that runs it.",
  alerts:
    "Dismiss an active alert by ID, which hides it from people until it ends, or restore it with dismissed false. If the cause comes back later, that starts a new alert. SwitchAlert with on false stops a condition for good, until someone turns it on again, and ends its active alerts. Give the condition and subject of an alert to turn it off just for that disk, machine or integration, or omit subject to turn the condition off everywhere. turnedOff lists what is off. Dismiss an alert or turn one off only when your person asks, or has said it doesn't matter to them. alerts-list has the details and links.",
  library: "Set the maximum upload size in bytes.",
  repos:
    "Send the whole layout with your changes. Use hidden for repo keys to hide from your dashboard only. Keep group IDs and order. Use distinct names and at most one group per repo. Use a new UUID for a new group.",
  github:
    "Ignore or show an unconnected GitHub owner directly. ConnectGithub (also replaces a token) and DisconnectGithub need approval. Use null for the first token's own account, otherwise give the owner. Never send a token. Your person enters it on the approval page.",
  tailscale:
    "Ignore or show a device by node ID directly. Connecting, replacing the credential and disconnecting need approval. Never send a secret. Your person enters it on the approval page.",
  sandboxes:
    "Each connected provider lists awake, notAwake and ended sandboxes under reading. Check failure before using cached readings. Fly.io costs are estimates. PlaceSandboxes moves Cloud sandboxes before a machine group ID, or last with null. Connecting, replacing a credential and disconnecting need approval. Never send credentials. Your person enters them on the approval page.",
  backups:
    "Every action needs approval. Use target folder to inspect the drive at /backups. For SetBackupFolder give its volume and identity, plus a schedule for the first destination. Only the host selects the path. SetBackupSchedule and encryption affect both destinations. BackUpNow and TurnOffBackups affect only the bucket. BackUpToFolder and DisableBackupFolder affect only the folder. A run request only queues work. Check for a new successful upload in finished before relying on it. Give the full schedule, retention and destination for SetBackups. Set replaceKeys for setup, a new endpoint, region or bucket, or key rotation. Never send keys. Only your person can enter or see them on the approval page. To restore, on a fresh host with compose.yaml and .env, run docker compose run --rm -T hub fleetfrog-hub restore < fleetfrog.tar. For encrypted files follow the encrypted restore instructions in the Backups guide.",
  machines:
    "SetMachineIcon accepts Device, Logo or Symbol with a name, Upload with an image or null to reset. Find names with actions-list, area icons, and a search term as target. Use folders to change scan roots. Pairing again and changing session collection for the machine or one tool require approval. ChangeAgent requires management on the machine and approval in either direction. Pass agent.revision as revision inside input. Management and adding transfer folders require the machine itself. Give target as a machine ID to edit it. Purpose leaves features unchanged. Links replace the whole list. archiveFolder is where the archive area moves copies. Changing it moves nothing, and FleetFrog stops listing copies in the old folder unless a repo folder holds them. Turning repos off hides the machine's repos and stops actions on them, without deleting anything. menuBar says whether FleetFrog shows in a Mac's menu bar, and appears only while a Mac that supports it is connected. SetMenuBar needs that connection too.",
  "machine-groups":
    "Save a group with its complete membership. Omit icon to keep it, use null to clear it or give a Lucide name, logo:docker, device:mac-mini or a 64×64 PNG data URL. Find names with actions-list, area icons, and a search term as target. Use a new UUID for a new group. Arrange all groups by ID. Deleting a group keeps the machines.",
};

const inputs = Struct.keys(SettingAction.cases).map((action) => {
  const schema = SettingAction.cases[action];

  const { schema: input, definitions } = Schema.toJsonSchemaDocument(schema.fields.input, {
    onExcessProperty: "error",
  });

  return {
    action,
    area: areaOf[action],
    input: {
      ...input,
      ...(Object.keys(definitions).length && { $defs: definitions }),
    },
  };
});

export function modelSettings(models: SetPrices, target: string) {
  const model = undatedModel(target);
  const override = models.find((entry) => entry.model === model) ?? null;

  return { model, override, listed: listedPrice(model) ?? null };
}

export function runnerSettings(prices: RunnerPrices) {
  const builtIn = RunnerType.literals.map((name) => {
    const runner = { _tag: "BuiltIn", name } as const;
    const { price, labels } = runnerRates[name];
    const override = prices.find((entry) => sameRunner(entry.runner, runner))?.price ?? null;

    return { runner, labels, default: price, override };
  });

  return { builtIn, custom: prices.filter(({ runner }) => runner._tag === "Label") };
}

export function revisionOf(area: string, current: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([area, current]))
    .digest("hex");
}

export function settingsPage(
  area: Area,
  current: unknown,
  revision = revisionOf(area, current),
  only?: SettingAction["_tag"],
) {
  return {
    current,
    help: help[area],
    revision,
    inputs: Object.fromEntries(
      inputs
        .filter((entry) => entry.area === area && (!only || entry.action === only))
        .map(({ action, input }) => [action, input]),
    ),
  };
}
