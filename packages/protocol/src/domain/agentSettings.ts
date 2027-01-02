import { Schema } from "effect";

import { type AgentCapabilities, Tier } from "./action.ts";

export const AgentPermission = Schema.Literals([
  "repositories",
  ...Tier.literals.filter((tier) => tier !== "management"),
  "t3-projects",
  "skills",
  "library-folders",
]);
export type AgentPermission = typeof AgentPermission.Type;

export const ReportedPermission = Schema.Literals([
  "repositories",
  "t3-projects",
  "skills",
  "library-folders",
]);

export const isReportedPermission = Schema.is(ReportedPermission);

export const AgentFolders = Schema.Struct({
  excluded: Schema.Array(Schema.String),
  send: Schema.Array(Schema.String),
  receive: Schema.Array(Schema.String),
  library: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type AgentFolders = typeof AgentFolders.Type;

export const AgentSetting = Schema.TaggedUnion({
  Permission: { tier: AgentPermission, allow: Schema.Boolean },
  Exclude: { path: Schema.NonEmptyString },
  Include: { path: Schema.NonEmptyString },
  RemoveTransferFolder: { path: Schema.NonEmptyString, receive: Schema.Boolean },
  ShowInLibrary: { path: Schema.NonEmptyString },
  HideFromLibrary: { path: Schema.NonEmptyString },
});
export type AgentSetting = typeof AgentSetting.Type;
export const AgentOperation = Schema.Union([AgentSetting, Schema.TaggedStruct("Folders", {})]);
export type AgentOperation = typeof AgentOperation.Type;

export const AgentSettingsResult = Schema.Struct({
  problem: Schema.NullOr(Schema.String),
  folders: Schema.NullOr(AgentFolders),
});
export type AgentSettingsResult = typeof AgentSettingsResult.Type;

export const permissionNames = {
  repositories: "Show repos",
  git: "Perform Git actions",
  cleanup: "Clean up repos and package caches",
  update: "Let the hub update FleetFrog",
  sessions: "Share AI coding sessions",
  containers: "Show containers",
  "container-control": "Control containers",
  "container-cleanup": "Clean up containers",
  send: "Send files",
  receive: "Receive files",
  "t3-projects": "Sync projects to T3 Code",
  skills: "Install skills and instructions",
  "library-folders": "Show folders in the Library",
} satisfies Record<AgentPermission, string>;

export const tierNames = {
  ...permissionNames,
  management: "Manage permissions from the dashboard",
} satisfies Record<Tier, string>;

export const libraryFolderWarnings = {
  ShowInLibrary:
    "Hub admins and their agents can read the files in this folder. Hidden files, keys and build folders are left out, and nothing on the machine changes.",
  HideFromLibrary: "Files stay on the machine. Copies saved to the Library stay there.",
  turnsOn: "This turns on Show folders in the Library.",
  turnsOnSaved:
    "This turns on Show folders in the Library, which also shows its saved folders again.",
  lastTurnsOff: "Removing the last folder turns off Show folders in the Library.",
};

export const consequences = {
  repositories:
    "Report Git repos and their status to the hub, and the names and sizes of large files and folders. If you've already allowed Git actions or cleaning up repos and package caches, those work again too.",
  git: "Fetch, pull, clone, switch branches and stash changes. These actions can change working files.",
  cleanup:
    "Archive repos, delete repos, branches, stashes and worktrees, discard changes and clear build files and package caches when you or an agent asks. Repos go to the Trash unless you choose otherwise. Worktrees, build files and caches don't.",
  update:
    "The hub can install signed updates and restart the agent. It does this by itself only if automatic updates are on.",
  sessions:
    "Send past and future sessions from enabled coding agents and their plan limits to the hub.",
  containers:
    "Report container names, images, ports and status to the hub. If you've already allowed controlling or cleaning up containers, that works again too.",
  "container-control":
    "Read logs, start, stop or restart containers and replace services. Replacing a container can permanently delete files stored inside it.",
  "container-cleanup":
    "Delete stopped containers and unused images, networks and volumes when you or an agent asks. They don't go to the Trash, so a deleted volume's data is gone for good.",
  send: "Send files from the folders you choose to your other linked machines.",
  receive: "Let your other linked machines write or replace files in the folders you choose.",
  "t3-projects":
    "Create, rename, combine and archive T3 Code projects to match FleetFrog when you ask. Threads and files are kept. The hub chooses each project's folders, and T3 Code's agents can read and change all of them.",
  skills:
    "Keep the skills, AGENTS.md and CLAUDE.md you publish in FleetFrog up to date on the machine. Coding agents follow them and can run the scripts inside them.",
  "library-folders":
    "Let hub admins and their agents read the files in the folders you choose. Hidden files, keys and build folders are left out, and nothing on the machine changes.",
} satisfies Record<AgentPermission, string>;

export function quotedPermission(tier: AgentPermission) {
  return `“${permissionNames[tier]}”`;
}

export function changeSummary(change: AgentSetting) {
  return AgentSetting.match(change, {
    Permission: ({ allow, tier }) =>
      (allow ? "Turned on " : "Turned off ") + quotedPermission(tier),
    Include: () => "Removed a session exclusion",
    Exclude: () => "Excluded a folder from session collection",
    RemoveTransferFolder: ({ receive }) =>
      receive ? "Removed a receive folder" : "Removed a send folder",
    ShowInLibrary: () => "Showed a folder in the Library",
    HideFromLibrary: () => "Stopped showing a folder in the Library",
  });
}

export function allowsPermission(caps: AgentCapabilities, permission: AgentPermission): boolean {
  if (permission === "repositories") {
    return caps.permissions?.repositories !== false;
  }

  return isReportedPermission(permission)
    ? caps.permissions?.[permission] === true
    : caps.allowedTiers.includes(permission);
}

export function foldersOpenedBy(
  op: AgentOperation,
  caps: AgentCapabilities | undefined,
): { list: "send" | "receive" | "library"; added?: string } | undefined {
  if (op._tag === "ShowInLibrary") {
    return caps && !allowsPermission(caps, "library-folders")
      ? { list: "library", added: op.path }
      : undefined;
  }

  if (op._tag !== "Permission" || !op.allow) {
    return undefined;
  }

  if (op.tier === "library-folders") {
    return { list: "library" };
  }

  return op.tier === "send" || op.tier === "receive" ? { list: op.tier } : undefined;
}

export function settingProblem(
  caps: AgentCapabilities | undefined,
  revision: string,
  op: AgentOperation,
) {
  if (!caps) {
    return "The machine is offline. Try again when it reconnects.";
  }

  if (!caps.policyReadable) {
    return "Fix the policy file on the machine first.";
  }

  if (!caps.settings) {
    return "Update the agent first.";
  }

  if (caps.settings.revision !== revision) {
    return "The settings changed. Check them and try again.";
  }

  if (!caps.allowedTiers.includes("management")) {
    return "Run fleetfrog agent allow management on the machine first.";
  }

  if (op._tag === "ShowInLibrary" || op._tag === "HideFromLibrary") {
    return caps.permissions?.["library-folders"] === undefined ? "Update the agent first." : null;
  }

  if (op._tag !== "Permission") {
    return null;
  }

  const { tier, allow } = op;

  if (isReportedPermission(tier) && caps.permissions?.[tier] === undefined) {
    return "Update the agent first.";
  }

  if (allowsPermission(caps, tier) === allow) {
    return allow ? "This permission is already on." : "This permission is already off.";
  }

  const transfer = tier === "send" || tier === "receive";

  if (allow && transfer && !(tier === "send" ? caps.settings.hasSend : caps.settings.hasReceive)) {
    return "Add a folder on the machine first.";
  }

  if (allow && tier === "library-folders" && !caps.settings.hasLibrary) {
    return "Choose a folder to show first, under Folders.";
  }

  if (
    allow &&
    (tier === "container-control" || tier === "container-cleanup") &&
    !caps.allowedTiers.includes("containers")
  ) {
    return `Turn on ${quotedPermission("containers")} first.`;
  }

  if (allow && (tier === "git" || tier === "cleanup") && !allowsPermission(caps, "repositories")) {
    return `Turn on ${quotedPermission("repositories")} first.`;
  }

  return null;
}
