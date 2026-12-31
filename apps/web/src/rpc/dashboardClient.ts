import { Cause, Result } from "effect";

import type { Effect, Stream } from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";

import type { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

export type DashboardClient = RpcClient.FromGroup<
  typeof DashboardRpcs,
  RpcClientError.RpcClientError
>;
type Failure<T> = T extends
  | Effect.Effect<unknown, infer E, unknown>
  | Stream.Stream<unknown, infer E, unknown>
  ? E
  : never;
export type DashboardError = Failure<ReturnType<DashboardClient[keyof DashboardClient]>>;

export const unreachable = "Can't reach the hub right now. Try again, or reload the page.";

export const storageUnavailable = "The hub couldn't access its data. Try again.";

const failureMessages = {
  StorageUnavailable: storageUnavailable,
  TraceReceiverMissing: "Connect a trace receiver first.",
  RepositoryLayoutChanged: "Your layout changed in another tab or device. Try again.",
  SessionCollectionUnavailable:
    "This machine can't collect sessions right now. Check its connection and session settings.",
  MenuBarUnavailable: "This Mac didn't answer. Check that it's online, then try again.",
  MachineNotFound: "That machine is no longer paired.",
  MachineAlreadyApproved:
    "This request was already approved. If the machine isn't in Fleet, start again on it.",
  FeatureUnsupported: "The agent on this machine can't do that.",
  FeatureOffOnMachine: "This is turned off on the machine. Turn it on there first.",
  RepositoryNotFound: "That repository is no longer on any machine.",
  NothingToRun: "There's nothing to run. The checkouts may have moved since the last scan.",
  NoCloneSource:
    "No machine has an HTTPS or SSH origin for this repository, so there's nothing to clone from.",
  UpdateCheckFailed: "The hub couldn't check for updates. Try again.",
  BatchNotFound: "That action is no longer in the history.",
  InvalidArchiveFolder:
    "That folder can't be this machine's Archive folder. It may hold one of its repository folders.",
  AgentNotUpdatable:
    "The agent can't update now. It may be offline, not allowed to update, already updating or already on the hub's version.",
  Denied: "You don't have access to this. Sign in again.",
  NotSignedIn: "You've been signed out. Sign in again to continue.",
  Forbidden: "Only admins can do that.",
  UserNotFound: "That user no longer exists.",
  EmailTaken: "Another user already has that email address.",
  ProjectsUnavailable:
    "Some project deletions may have finished or still be in progress. Try deleting the user again.",
  LastAdmin: "The hub needs at least one admin. Make someone else an admin first.",
  RoleManagedByGroup: "The provider's admin group sets roles, so change them there.",
  OnlyWayToSignIn: "You couldn't sign in again without Tailscale.",
  CannotChangeOwnRole: "You can't change your own role.",
  WrongPassword: "Your current password is wrong.",
  ManagedByProvider: "Your sign-in provider sets this, so change it there.",
  MachineGroupChanged:
    "The group changed while you were editing it. Close the editor and check the group before trying again.",
  MachineGroupNameTaken: "Another group has that name. Choose a different one.",
  InvalidImage: "Choose a PNG, JPEG or WebP image under 512 KB.",
  ProviderRejected: "The sign-in provider didn't accept those settings.",
  BucketRejected: "The hub couldn't use that bucket.",
  SettingRejected: "The hub couldn't save these settings.",
  BackupKeyLost:
    "This hub no longer has its backup key. Backups you've already made still open with the key you saved. To get a new key, turn encryption off, then on again.",
  GithubRejected: "GitHub didn't accept that token.",
  TailscaleRejected: "Tailscale didn't accept that client secret.",
  SandboxKeyRejected: "The provider didn't accept that key.",
  InvalidIcon: "Choose a PNG, JPEG, WebP, SVG or ICO image under 256 KB.",
  TooManyAttempts: "Too many wrong passwords. Wait a few minutes, then try again.",
  TailscaleServeUnavailable: "The hub couldn't find its address on your tailnet.",
  RpcClientError: "The hub did not respond. Check that it is still running.",
} satisfies Record<DashboardError["_tag"], string>;

export function describeCause(cause: Cause.Cause<DashboardError>): string {
  const error = Cause.findError(cause);

  if (Result.isFailure(error)) {
    return "The hub request failed. Try again.";
  }

  if (error.success._tag === "AgentNotUpdatable") {
    if (error.success.pendingRelease !== undefined) {
      return `The agent download for FleetFrog ${error.success.pendingRelease} isn't available yet. Try again after it's released.`;
    }

    if (error.success.busy) {
      return "Wait for the repo actions on this machine to finish or cancel them before updating the agent.";
    }
  }

  return error.success._tag === "ProviderRejected" ||
    error.success._tag === "BucketRejected" ||
    error.success._tag === "SettingRejected" ||
    error.success._tag === "GithubRejected" ||
    error.success._tag === "SandboxKeyRejected" ||
    error.success._tag === "TailscaleRejected" ||
    error.success._tag === "OnlyWayToSignIn" ||
    error.success._tag === "TailscaleServeUnavailable"
    ? error.success.message
    : failureMessages[error.success._tag];
}
