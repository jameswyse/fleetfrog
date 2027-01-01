import { agentNames } from "#/ui/agentNames.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { conditionLabel } from "@fleetfrog/protocol/domain/alert";
import {
  HubEvent,
  type AccountField,
  type ApprovalAction,
  type OidcField,
  type OwnerDetail,
  type ProjectChange,
} from "@fleetfrog/protocol/domain/hubEvent";
import { cacheName } from "@fleetfrog/protocol/domain/packageCaches";

import { purposeLabels } from "../../fleet/PurposeSelect.ts";
import { placeLabel } from "../alerts/alertDescriptions.ts";
import { priceText } from "../prices/priceText.ts";

import type { ActionBatch, ActivityEntry } from "@fleetfrog/protocol/domain/activity";
import type { BackupField } from "@fleetfrog/protocol/domain/backup";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

type EventEntry = Extract<ActivityEntry, { _tag: "Event" }>;

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });

const accountFields = {
  Name: "name",
  Email: "email",
  Role: "role",
  Password: "password",
  Provider: "OpenID Connect sign-in",
  Tailscale: "Tailscale sign-in",
  StorageAllowance: "Library storage allowance",
} satisfies Record<AccountField, string>;

const oidcFields = {
  providerName: "name",
  issuerUrl: "issuer URL",
  clientId: "client ID",
  clientSecret: "client secret",
  dashboardUrl: "dashboard URL",
  adminGroup: "admin group",
  requiredGroup: "sign-in group",
} satisfies Record<OidcField, string>;

const backupFields = {
  endpoint: "endpoint",
  region: "region",
  bucket: "bucket",
  folder: "folder",
  accessKeyId: "access key ID",
  secretAccessKey: "secret access key",
  every: "frequency",
  hour: "time",
  timeZone: "time zone",
  keep: "latest number to keep",
  keepDaily: "daily number to keep",
  keepWeekly: "weekly number to keep",
  keepMonthly: "monthly number to keep",
  keepYearly: "yearly number to keep",
} satisfies Record<BackupField, string>;

const signInMethods = {
  passwords: "password sign-in",
  provider: "OpenID Connect sign-in",
  tailscale: "Tailscale sign-in",
} satisfies Record<Extract<HubEvent, { _tag: "SignInMethodChanged" }>["method"], string>;

const featureNames = {
  repositories: "repositories",
  sessions: "agent sessions",
} satisfies Record<MachineFeature, string>;

const projectChanges = {
  RepositoryLinked: (project) => `Linked a repository to the project ${project}`,
  RepositoryChanged: (project) => `Changed a repository link in the project ${project}`,
  RepositoryUnlinked: (project) => `Unlinked a repository from the project ${project}`,
  ReferenceAdded: (project) => `Added a reference to the project ${project}`,
  ReferenceChanged: (project) => `Changed a reference in the project ${project}`,
  ReferenceRemoved: (project) => `Removed a reference from the project ${project}`,
  ServicesOrdered: (project) => `Changed the service order in the project ${project}`,
  RecordAdded: (project) => `Added a record to the project ${project}`,
  RecordConfirmed: (project) => `Confirmed a result in the project ${project}`,
  RecordDeleted: (project) => `Deleted a record from the project ${project}`,
  ProblemReported: (project) => `Reported a problem in the project ${project}`,
  ProblemUpdatePosted: (project) => `Posted a problem update in the project ${project}`,
  ProblemUpdateEdited: (project) => `Edited a problem update in the project ${project}`,
  ProblemUpdateDeleted: (project) => `Deleted a problem update in the project ${project}`,
  ProblemsMerged: (project) => `Merged duplicate problems in the project ${project}`,
  ProblemSeparated: (project) => `Separated a merged problem in the project ${project}`,
  ProblemEdited: (project) => `Edited a problem in the project ${project}`,
  ProblemFixed: (project) => `Marked a problem as fixed in the project ${project}`,
  ProblemDismissed: (project) => `Marked a problem as not worth fixing in the project ${project}`,
  ProblemReopened: (project) => `Reopened a problem in the project ${project}`,
  ProblemDeleted: (project) => `Deleted a problem from the project ${project}`,
} satisfies Record<ProjectChange, (project: string) => string>;

function lowercaseFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

const askedToDo = {
  DeleteProject: (name) => `permanently delete the project “${name}”`,
  DeleteRecord: (name) => `permanently delete the record “${name}”`,
  DeleteSession: (name) => `permanently delete session ${name}`,
  DeleteLibraryVersion: (name) => `permanently delete “${name}”`,
  Discard: (name) => `discard changes in ${name}`,
  DeleteLibraryComment: (name) => `permanently delete a comment on “${name}”`,
  DeleteLibraryItem: (name) => `permanently delete “${name}”`,
  ClearRebuildable: () => "permanently clear build files",
  Trash: (name) => `move ${name} to the Trash and delete its caches`,
  DeleteCopy: (name) => `permanently delete ${name}`,
  RemoveWorktree: (name) => `remove the worktree ${name}`,
  UpdateService: (name) => `change the service ${name}`,
  CleanPackageCache: (name) => `clean up the ${name}`,
  CleanContainers: (name) => `delete ${name}`,
  DeleteArchive: (name) => `permanently delete ${name} from the shared archive`,
  EmptyTrash: (name) => `permanently delete ${name}`,
  ChangeSettings: lowercaseFirst,
  EmptyTrashAutomatically: (name) => `empty the Trash automatically ${name}`,
  RemoveMachine: (name) => `remove ${name} from FleetFrog`,
  SyncToT3Code: (name) => `sync ${name} to T3 Code`,
  PublishSkills: (name) => `publish ${name}`,
} satisfies Record<ApprovalAction, (name: string) => string>;

const revocations = {
  Owner: (client) => `Revoked access for ${client}`,
  SignedOut: (client) => `Signed out ${client}`,
  RefreshTokenReused: (client) =>
    `Disconnected ${client} because an old refresh token was used again`,
  CodeReused: (client) => `Disconnected ${client} because its sign-in code was used twice`,
} satisfies Record<
  Extract<HubEvent, { _tag: "ClientRevoked" }>["reason"],
  (client: string) => string
>;

const roles = { admin: "an admin", user: "a user" } as const;

function libraryTarget({ name, version }: OwnerDetail) {
  if (name === undefined) {
    return "a Library item";
  }

  return version === undefined ? `“${name}”` : `version ${version} of “${name}”`;
}

const groupMembership = {
  admin: "because they’re in the OpenID Connect admin group",
  user: "because they’re not in the OpenID Connect admin group",
} as const;

function describeT3ProjectUpdate(
  { machineName, confirmed }: Extract<HubEvent, { _tag: "ProjectMirrored" }>,
  detail: OwnerDetail | null,
) {
  const verb = confirmed ? "Synced" : "May have synced";

  if (detail?.name === undefined || detail.mirrored === undefined) {
    return `${verb} a project to T3 Code on ${machineName}`;
  }

  const { name, previousName, mirrored } = detail;
  const { added, restored, previousIcon, folders, archived } = mirrored;

  const parts = [
    added && "added it",
    restored && "unarchived it",
    previousName !== undefined && `renamed it from “${previousName}”`,
    previousIcon !== undefined &&
      (previousIcon === null ? "gave it an icon" : `changed its icon from ${previousIcon}`),
    folders.length > 0 && `added ${list.format(folders)}`,
    archived.length > 0 && `archived ${list.format(archived.map((title) => `“${title}”`))}`,
  ].filter((part) => part !== false);

  return `${verb} the project ${name} to T3 Code on ${machineName}: ${list.format(parts)}`;
}

function describeAccountChange({
  name,
  fields,
  role,
  roleFrom,
}: Extract<HubEvent, { _tag: "AccountChanged" }>) {
  const others = fields.filter((field) => field !== "Role").map((field) => accountFields[field]);

  if (!fields.includes("Role")) {
    return `Changed ${name}’s ${list.format(others)}`;
  }

  const assigned = `Made ${name} ${roles[role]}`;

  if (roleFrom === "ProviderGroup") {
    return `${assigned} ${groupMembership[role]}`;
  }

  return others.length === 0 ? assigned : `${assigned} and changed their ${list.format(others)}`;
}

function describeItemChange({
  name,
  previousName,
  projectsChanged,
  folder,
  pinned,
  iconChanged,
}: OwnerDetail) {
  if (name === undefined) {
    return "Changed a Library item";
  }

  const changes: Array<{ readonly first: string; readonly further: string }> = [];

  if (projectsChanged) {
    changes.push({ first: `Changed the project of “${name}”`, further: "changed its project" });
  }

  if (folder !== undefined) {
    const where = folder === null ? "out of its folder" : `to the folder “${folder}”`;
    changes.push({
      first: `Moved “${name}” ${where} in the Library`,
      further: `moved it ${where}`,
    });
  }

  if (pinned !== undefined) {
    const verb = pinned ? "pinned" : "unpinned";
    changes.push({
      first: `${pinned ? "Pinned" : "Unpinned"} “${name}” in the Library`,
      further: `${verb} it`,
    });
  }

  if (iconChanged) {
    changes.push({
      first: `Changed the icon of “${name}” in the Library`,
      further: "changed its icon",
    });
  }

  if (previousName !== undefined) {
    return list.format([
      `Renamed “${previousName}” to “${name}” in the Library`,
      ...changes.map(({ further }) => further),
    ]);
  }

  const [start, ...rest] = changes;

  return start === undefined
    ? "Changed a Library item"
    : list.format([start.first, ...rest.map(({ further }) => further)]);
}

function describeClientChange({
  name,
  previousName,
  projectsChanged,
  sessionAccess,
  settingsAccess,
  containersAccess,
  containerControlAccess,
  containerCleanupAccess,
  skillsAccess,
  fleetAccess,
}: OwnerDetail) {
  const changes: Array<(client: string) => string> = [];

  if (previousName !== undefined) {
    changes.push((client) => `Renamed the client ${previousName} to ${client}`);
  }

  if (projectsChanged) {
    changes.push((client) => `Changed the projects ${client} can use`);
  }

  if (sessionAccess !== undefined) {
    changes.push((client) =>
      sessionAccess
        ? `Allowed ${client} to read sessions`
        : `Stopped ${client} from reading sessions`,
    );
  }

  if (containerControlAccess !== undefined) {
    changes.push((client) =>
      containerControlAccess
        ? `Allowed ${client} to control containers and read logs`
        : `Stopped ${client} from controlling containers`,
    );
  }

  if (containerCleanupAccess !== undefined) {
    changes.push((client) =>
      containerCleanupAccess
        ? `Allowed ${client} to request Docker clean-up`
        : `Stopped ${client} from requesting Docker clean-up`,
    );
  }

  if (skillsAccess !== undefined) {
    changes.push((client) =>
      skillsAccess
        ? `Allowed ${client} to edit the skills draft`
        : `Stopped ${client} from editing the skills draft`,
    );
  }

  if (containersAccess !== undefined) {
    changes.push((client) =>
      containersAccess
        ? `Allowed ${client} to read containers`
        : `Stopped ${client} from reading containers`,
    );
  }

  if (fleetAccess !== undefined) {
    changes.push((client) =>
      fleetAccess
        ? `Allowed ${client} to act on repos and machines`
        : `Stopped ${client} from acting on repos and machines`,
    );
  }

  if (settingsAccess !== undefined) {
    changes.push((client) =>
      settingsAccess
        ? `Allowed ${client} to change settings`
        : `Stopped ${client} from changing settings`,
    );
  }

  const [first, ...rest] = changes;

  if (first === undefined) {
    return name === undefined ? "Changed a client" : `Named the client ${name}`;
  }

  return list.format([
    first(name ?? "a client"),
    ...rest.map((change) => lowercaseFirst(change("it"))),
  ]);
}

export function describeEvent({ event, detail }: Pick<EventEntry, "event" | "detail">): string {
  const { name, previousName, change, version, askedBy = "a client" } = detail ?? {};
  const asked = (action: ApprovalAction) => askedToDo[action](name ?? "something");
  const item = libraryTarget(detail ?? {});
  const client = name ?? "a client";

  return HubEvent.match(event, {
    RescanRequested: ({ machineName }) => `Requested a rescan of ${machineName}`,
    CancellationRequested: ({ runId }) =>
      runId ? "Asked to cancel a run" : "Asked to cancel the rest of a batch",
    MachinePaired: ({ machineName }) => `Paired ${machineName}`,
    ContainerLogsOpened: ({ machineName, container }) =>
      "Opened logs for " + container + " on " + machineName,
    ServiceUpdateRequested: ({ machineName, target, restore }) =>
      "Requested " +
      (restore ? "restoration" : "an update") +
      " of " +
      target +
      " on " +
      machineName,
    PackageCacheCleanupRequested: ({ machineName, tool }) =>
      `Requested cleanup of the ${cacheName(tool)} on ${machineName}`,
    PackageCacheCleanupFinished: ({ machineName, tool, outcome }) => {
      const status = {
        Cleaned: "finished",
        Skipped: "was skipped",
        Failed: "failed",
        Unknown: "wasn't confirmed",
      }[outcome];

      return `${cacheName(tool)} cleanup on ${machineName} ${status}`;
    },
    ContainerCleanupRequested: ({ machineName, targets }) =>
      "Requested deletion of " + targets.join(", ") + " on " + machineName,
    ContainerControlRequested: ({ machineName, action, target }) =>
      `Requested to ${action} ${target} on ${machineName}`,
    MachineRemoved: ({ machineName }) => `Removed ${machineName}`,
    MachineRenamed: ({ from, to }) => `Renamed ${from} to ${to}`,
    DiscoveryRootsChanged: ({ machineName, roots }) =>
      roots.length === 0
        ? `Removed every repository folder on ${machineName}`
        : `Set the repository folders on ${machineName} to ${roots.join(", ")}`,
    PollingChanged: () => "Changed the scan intervals",
    IntegrationsChanged: () => "Changed the integration settings",
    CleanupChanged: () => "Changed the ignored branches",
    TracingChanged: ({ enabled }) => `Turned tracing ${enabled ? "on" : "off"}`,
    AutomationChanged: ({ patch: { updateAgents, emptyTrashDays } }) => {
      if (updateAgents !== undefined) {
        return `Turned ${updateAgents ? "on" : "off"} automatic agent updates`;
      }

      return emptyTrashDays
        ? `Set the repos trash to empty after ${emptyTrashDays} days`
        : "Stopped emptying the repos trash automatically";
    },
    RunnerPriceChanged: ({ runner, price }) =>
      price === null
        ? runner._tag === "BuiltIn"
          ? `Restored the default price for ${runner.name} runners`
          : `Removed the price for the runner label ${runner.name}`
        : `Set the price for ${runner.name} runners to $${price} per minute`,
    PriceChanged: ({ model, price }) =>
      price === null
        ? `Removed the price of ${model}`
        : `Set the price of ${model} to ${priceText(price)}`,
    ArchiveFolderChanged: ({ machineName, folder }) =>
      folder === null
        ? `Turned off archiving on ${machineName}`
        : `Set the Archive folder on ${machineName} to ${folder}`,
    MachineFeatureChanged: ({ machineName, feature, enabled }) =>
      `Turned ${enabled ? "on" : "off"} ${featureNames[feature]} on ${machineName}`,
    MachinePurposeChanged: ({ machineName, purpose }) =>
      purpose === null
        ? `Removed the purpose of ${machineName}`
        : `Set the purpose of ${machineName} to ${purposeLabels[purpose]}`,
    MachineFleetStatsChanged: ({ machineName, includeInFleetStats }) =>
      includeInFleetStats
        ? `Included ${machineName} in fleet stats`
        : `Excluded ${machineName} from fleet stats`,
    MachineSshNameChanged: ({ machineName, sshName }) =>
      sshName
        ? `Set the SSH name for ${machineName} to ${sshName}`
        : `Cleared the SSH name for ${machineName}`,
    MachineLinksChanged: ({ machineName, links }) =>
      links.length === 0
        ? `Removed every link on ${machineName}`
        : `Set the links on ${machineName} to ${links.map((link) => `${link.name} (${link.address})`).join(", ")}`,
    FileTransfer: ({ state, from, to, source, destination, names, bytes, files, replacements }) => {
      const action = {
        Started: "Started sending",
        Sent: "Sent",
        Failed: "Failed to send",
        Cancelled: "Cancelled sending",
      }[state];

      const more = files > names.length ? ` and ${files - names.length} more` : "";
      const replaced = replacements > 0 ? `, ${replacements} marked for replacement` : "";

      return `${action} ${names.join(", ")}${more} (${formatBytes(bytes)}${replaced}) from ${from} ${source} to ${to} ${destination}`;
    },
    RepositoryFolderCreated: ({ machineName, path }) => `Created ${path} on ${machineName}`,
    AgentPermissionUnconfirmed: ({ machineName, request }) =>
      "No reply to the request to " + request + " on " + machineName,
    AgentPermissionChanged: ({ machineName, change: summary }) => summary + " on " + machineName,
    AgentUpdateStarted: ({ machineName, version: target }) =>
      `Started updating ${machineName} to ${target}`,
    SessionCollectionChanged: ({ machineName, tool, enabled }) =>
      enabled
        ? `Started collecting ${agentNames[tool]} sessions from ${machineName}`
        : `Stopped collecting ${agentNames[tool]} sessions from ${machineName}`,
    LibrarySettingsChanged: ({ maximumFileBytes }) =>
      `Set the maximum upload size to ${formatBytes(maximumFileBytes)}`,
    BackupSettingsChanged: ({ fields }) =>
      `Changed the backup ${list.format(fields.map((field) => backupFields[field]))}`,
    AlertDismissalChanged: ({ title, dismissed }) =>
      `${dismissed ? "Dismissed" : "Restored"} the alert "${title}"`,
    AlertSwitched: ({ condition, title, place, on }) =>
      `Turned ${on ? "on" : "off"} ${title === null ? `"${conditionLabel(condition)}" alerts` : `the alert "${title}"`}${place === null ? "" : ` for ${placeLabel(condition, place)}`}`,
    BackupsTurnedOff: () => "Turned off backups to a bucket",
    BackupEncryptionChanged: ({ encrypted }) =>
      encrypted ? "Turned on backup encryption" : "Turned off backup encryption",
    BackupKeyShown: () => "Viewed the backup key",
    BackupFolderChanged: ({ enabled }) =>
      enabled ? "Set up backups to a mounted folder" : "Turned off backups to the mounted folder",
    BackupScheduleChanged: () => "Changed the backup schedule",
    FolderBackupFinished: ({ bytes }) =>
      `Saved a ${formatBytes(bytes)} backup to the mounted folder`,
    FolderBackupFailed: ({ reason }) => `Couldn’t save a folder backup. ${reason}`,
    BackupFinished: ({ bytes }) => `Saved a ${formatBytes(bytes)} backup to the bucket`,
    BackupFailed: ({ reason }) => `Couldn’t save a backup. ${reason}`,
    GithubConnected: ({ login, owner, replaced }) => {
      if (owner === undefined) {
        return `Connected GitHub as ${login}`;
      }

      return replaced
        ? `Replaced the GitHub token for ${owner}, connected as ${login}`
        : `Connected GitHub for ${owner} as ${login}`;
    },
    GithubDisconnected: ({ owner }) =>
      owner === undefined ? "Disconnected GitHub" : `Disconnected GitHub for ${owner}`,
    IgnoredGithubOwnersChanged: ({ owner, ignored }) =>
      ignored ? `Ignored ${owner} on GitHub` : `Stopped ignoring ${owner} on GitHub`,
    BoatConnected: ({ replaced }) => (replaced ? "Replaced the Boat key" : "Connected Boat"),
    BoatDisconnected: () => "Disconnected Boat",
    ExeDevConnected: ({ replaced }) =>
      replaced ? "Replaced the exe.dev token" : "Connected exe.dev",
    ExeDevDisconnected: () => "Disconnected exe.dev",
    FlyConnected: ({ replaced }) => (replaced ? "Replaced the Fly.io token" : "Connected Fly.io"),
    FlyDisconnected: () => "Disconnected Fly.io",
    TailscaleConnected: ({ replaced }) =>
      replaced ? "Replaced the Tailscale client secret" : "Connected Tailscale",
    TailscaleDisconnected: () => "Disconnected Tailscale",
    AccountCreated: ({ name: person, role, roleFrom }) =>
      role === "admin" && roleFrom === "ProviderGroup"
        ? `Added ${person} as ${roles.admin} ${groupMembership.admin}`
        : `Added ${person} as ${roles[role]}`,
    AccountChanged: describeAccountChange,
    AccountDeleted: ({ name: person }) => `Deleted ${person}’s account`,
    SignInMethodChanged: ({ method, enabled }) =>
      enabled ? `Turned on ${signInMethods[method]}` : `Turned off ${signInMethods[method]}`,
    SignInTurnedOff: () => "Turned off sign-in",
    OidcSettingsChanged: ({ fields }) =>
      `Changed the OpenID Connect ${list.format(fields.map((field) => oidcFields[field]))}`,
    ProjectCreated: () =>
      name === undefined ? "Created a project" : `Created the project ${name}`,
    ProjectRenamed: () =>
      name === undefined || previousName === undefined
        ? "Renamed a project"
        : `Renamed the project ${previousName} to ${name}`,
    ProjectChanged: () =>
      name === undefined || change === undefined
        ? "Changed a project"
        : projectChanges[change](name),
    ProjectDeleted: () =>
      name === undefined ? "Deleted a project" : `Deleted the project ${name}`,
    ProjectMirrored: (mirrored) => describeT3ProjectUpdate(mirrored, detail),
    LibraryVersionSaved: () =>
      name !== undefined && version === 1 ? `Saved “${name}” to the Library` : `Saved ${item}`,
    LibraryItemChanged: () => describeItemChange(detail ?? {}),
    LibraryArchived: () => `Archived ${item}`,
    LibraryUnarchived: () => `Restored ${item} from the Library archive`,
    LibraryTrashed: () => `Moved ${item} to the Library trash`,
    LibraryRestored: () => `Restored ${item} from the Library trash`,
    LibraryExpired: () => `Permanently deleted ${item} after 30 days in the Library trash`,
    LibraryErased: () => `Permanently deleted ${item} from the Library trash`,
    ClientConnected: ({ through }) =>
      through === "SignIn"
        ? `Connected ${client} by signing in`
        : `Connected ${client} with a token`,
    ClientSettingChanged: ({ setting }) =>
      ({
        icon: "Changed a machine icon",
        disk: "Changed which disk Fleet shows",
        groups: "Changed machine groups",
        repos: "Changed the Repos layout",
        preferences: "Changed personal preferences",
        gravatar: "Turned off Gravatar",
        providerIcon: "Changed the sign-in provider icon",
        tailscale: "Changed which Tailscale devices to ignore",
        menuBar: "Showed or hid FleetFrog in a Mac’s menu bar",
      })[setting],
    ActionRequested: ({ action }) => `Asked for approval to ${asked(action)}`,
    ActionApproved: ({ action }) => `Approved ${askedBy}’s request to ${asked(action)}`,
    ActionDeclined: ({ action }) => `Declined ${askedBy}’s request to ${asked(action)}`,
    ClientChanged: () => describeClientChange(detail ?? {}),
    ClientRevoked: ({ reason }) => revocations[reason](client),
    SkillsPublished: () => {
      const published = `Published version ${detail?.version ?? ""} of the skills`;

      return detail?.restoredFrom === undefined
        ? published
        : `${published}, restored from version ${detail.restoredFrom}`;
    },
    SessionMoved: () =>
      name === undefined
        ? "Moved a session to another project"
        : previousName === undefined
          ? `Moved a session to ${name}`
          : `Moved a session from ${previousName} to ${name}`,
    SessionDeleted: () => "Deleted a session’s history",
  });
}

export function describeRequester({ requestedBy, clientLabel }: ActionBatch) {
  return requestedBy && "viaClient" in requestedBy
    ? `${clientLabel ?? "a client"} for ${requestedBy.name}`
    : requestedBy?.name;
}

export function describeActor({
  by,
  detail,
  event,
}: Pick<EventEntry, "by" | "detail" | "event">): string | null {
  if (by === null) {
    return event._tag === "LibraryExpired" ? "FleetFrog" : null;
  }

  return "viaClient" in by ? `${detail?.viaClient ?? "a client"} for ${by.name}` : by.name;
}

export function eventMachine(event: HubEvent): string {
  if (event._tag === "MachineRenamed") {
    return event.to;
  }

  return "machineName" in event ? event.machineName : "";
}
