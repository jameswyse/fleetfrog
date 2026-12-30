import { Schema } from "effect";

import { type AgentCapabilities, Tier } from "./action.ts";

export const AgentPermission = Schema.Literals(
  Tier.literals.filter((tier) => tier !== "management"),
);
export type AgentPermission = typeof AgentPermission.Type;

export const AgentFolders = Schema.Struct({
  excluded: Schema.Array(Schema.String),
  send: Schema.Array(Schema.String),
  receive: Schema.Array(Schema.String),
});
export type AgentFolders = typeof AgentFolders.Type;

export const AgentSetting = Schema.TaggedUnion({
  Permission: { tier: AgentPermission, allow: Schema.Boolean },
  Exclude: { path: Schema.NonEmptyString },
  Include: { path: Schema.NonEmptyString },
  RemoveTransferFolder: { path: Schema.NonEmptyString, receive: Schema.Boolean },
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
  git: "Git actions",
  cleanup: "Repo clean-up",
  update: "Agent updates",
  sessions: "Sessions",
  containers: "Container inventory",
  "container-control": "Container control",
  "container-cleanup": "Container clean-up",
  send: "Send files",
  receive: "Receive files",
} satisfies Record<AgentPermission, string>;

export const consequences = {
  git: "Fetch, pull, clone, switch branches and stash changes. This can change working files.",
  cleanup: "Discard work, delete repos and empty the Trash. Some deletions are permanent.",
  update: "Install a newer signed release and restart the agent.",
  sessions: "Send past and future sessions from enabled tools and report plan limits.",
  containers:
    "Show container names, images, ports and status. This also restores any allowed control and clean-up actions.",
  "container-control":
    "Read logs, stop or restart containers and replace services. Files in containers can be lost.",
  "container-cleanup":
    "Delete stopped containers and unused Docker resources, including volumes. This can permanently delete data.",
  send: "Send files from these folders to another machine in the transfer group.",
  receive: "Let another machine in the transfer group write or replace files in these folders.",
} satisfies Record<AgentPermission, string>;

export function changeSummary(change: AgentSetting) {
  return AgentSetting.match(change, {
    Permission: ({ allow, tier }) => (allow ? "Turned on " : "Turned off ") + permissionNames[tier],
    Include: () => "Removed a session exclusion",
    Exclude: () => "Excluded a folder from session collection",
    RemoveTransferFolder: ({ receive }) =>
      receive ? "Removed a receive folder" : "Removed a send folder",
  });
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

  if (op._tag !== "Permission") {
    return null;
  }

  const { tier, allow } = op;

  if (caps.allowedTiers.includes(tier) === allow) {
    return allow ? "This permission is already on." : "This permission is already off.";
  }

  const transfer = tier === "send" || tier === "receive";

  if (allow && transfer && !(tier === "send" ? caps.settings.hasSend : caps.settings.hasReceive)) {
    return "Add a folder on the machine first.";
  }

  if (
    allow &&
    (tier === "container-control" || tier === "container-cleanup") &&
    !caps.allowedTiers.includes("containers")
  ) {
    return "Turn on container inventory first.";
  }

  return null;
}
