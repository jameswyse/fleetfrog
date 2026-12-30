import { createHmac } from "node:crypto";

import { Effect, Schema, Struct, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { AdminSetting } from "@fleetfrog/protocol/dashboard/adminSettings";
import { SettingRejected, type ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import { RequestedSetting, PersonalSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import { sandboxProviderNames, SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { BackupEncryption } from "../backups/backupEncryption.ts";
import { BackupStore, type StoredBackups } from "../backups/backupStore.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { listGrants } from "../client/clientGrants.ts";
import { GithubStore } from "../github/githubStore.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { SandboxesPlaceStore } from "../sandboxes/sandboxesPlaceStore.ts";
import { TailscaleStore } from "../tailscale/tailscaleStore.ts";
import { adminSettings } from "./adminSettings.ts";
import { clientHint, personalSettings } from "./personalSettings.ts";
import { showUnseen } from "./untrustedText.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const publicPlan = (saved: StoredBackups | null) =>
  saved && Struct.omit(saved, ["accessKeyId", "secretAccessKey", "addressing"]);

export const decodeRequestedSetting = Schema.decodeUnknownEffect(
  Schema.Struct({ change: RequestedSetting }),
);

export const rejectSetting = (message: string) => new SettingRejected({ message });

type Findings = Extract<ApprovalFindings, { _tag: "ChangeSettings" }>;

export const reviewSettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into settings(id) values(1) on conflict (id) do nothing`.pipe(Effect.orDie);

  const [{ revisionKey }] =
    yield* sql`select approval_revision_key as "revisionKey" from settings where id=1`.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ revisionKey: Schema.String })])),
      ),
      Effect.orDie,
    );

  const privateRevision = (area: string, value: unknown) =>
    createHmac("sha256", revisionKey)
      .update(JSON.stringify([area, value]))
      .digest("hex");

  const admin = (yield* adminSettings)(privateRevision);
  const personal = (yield* personalSettings)(privateRevision);
  const github = yield* GithubStore;
  const tailscale = yield* TailscaleStore;
  const placement = yield* SandboxesPlaceStore;
  const sandboxes = yield* SandboxConnections;
  const store = yield* BackupStore;
  const encryption = yield* BackupEncryption;
  const backups = yield* BucketBackups;

  const sandboxState = (lock?: "forDecision") =>
    Effect.gen(function* () {
      const providers = yield* Effect.forEach(SandboxProvider.literals, (provider) => {
        const connection = sandboxes[provider].store;

        return lock ? connection.readForUpdate : SubscriptionRef.get(connection.connection);
      });

      const before = yield* lock ? placement.readForUpdate : SubscriptionRef.get(placement.before);

      return { providers, before };
    });

  const backupState = (lock?: "forDecision") =>
    Effect.gen(function* () {
      const settings = yield* lock ? store.readForUpdate : SubscriptionRef.get(store.settings);

      const recipient = yield* lock
        ? encryption.readForUpdate
        : SubscriptionRef.get(encryption.recipient);

      const folder = yield* lock ? store.readFolder : SubscriptionRef.get(store.folder);

      const savedPolicy = yield* lock
        ? store.readSavedPolicy
        : SubscriptionRef.get(store.savedPolicy);

      return {
        settings,
        recipient,
        folder,
        ...(!settings && !folder && savedPolicy && { savedPolicy }),
      };
    });

  const inspect = Effect.fnUntraced(function* (
    ownerId: UserId,
    requester: string,
    change: RequestedSetting,
    lock?: "forDecision",
  ) {
    const result = (
      name: string,
      target: string,
      facts: string,
      values: Partial<Findings>,
      problem: string | null = null,
      revision = facts,
    ) => ({
      revision,
      name,
      target,
      facts,
      problem,
      title: undefined,
      machine: change._tag === "ChangeAgent" ? values.host?.name : undefined,
      describe: (seen: ReadonlySet<string>): Findings => ({
        _tag: "ChangeSettings",
        connected: false,
        login: null,
        ignored: 0,
        backups: null,
        encrypted: false,
        ...values,
        change,
        changedSinceAsked: !seen.has(facts),
      }),
    });

    if (Schema.is(AdminSetting)(change)) {
      const found = yield* admin.inspect(ownerId, change, lock);
      const { user } = found.values;
      const requesterHint = clientHint(yield* listGrants(ownerId), requester);

      return result(
        found.name,
        found.target,
        privateRevision("admin", [found.facts, requesterHint]),
        {
          ...found.values,
          ...(user && { user: { ...user, displayName: showUnseen(user.displayName) } }),
          ...(requesterHint && { requesterHint }),
        },
        found.problem,
        found.revision,
      );
    }

    if (Schema.is(PersonalSetting)(change)) {
      const found = yield* personal.inspect(ownerId, change, lock);

      const grants = "grants" in found ? found.grants : yield* listGrants(ownerId);
      const requesterHint = clientHint(grants, requester);

      const targetHint =
        "clientId" in change.input ? clientHint(grants, change.input.clientId) : undefined;

      const facts = privateRevision("personal", [
        "identity" in found ? found.identity : found.revision,
        requesterHint,
        targetHint,
      ]);

      return result(
        found.name,
        found.target,
        facts,
        {
          ...found.values,
          ...(requesterHint && { requesterHint }),
          ...(targetHint && { clientHint: targetHint }),
        },
        found.problem,
        found.revision,
      );
    }

    const disconnected = "This connection is already off.";

    if (change._tag === "ConnectGithub" || change._tag === "DisconnectGithub") {
      const saved = yield* lock ? github.readForUpdate : SubscriptionRef.get(github.connection);

      const owner =
        change._tag === "ConnectGithub" ? change.input.owner : change.input.disconnectOwner;

      const existing = saved?.connections.find((connection) => connection.owner === owner);
      const connect = change._tag === "ConnectGithub";
      const name = `${connect ? "Connect" : "Disconnect"} GitHub${owner === null ? "" : " for " + owner}`;

      return result(
        name,
        "github/" + (owner ?? ""),
        privateRevision(
          "github",
          owner === null ? saved : [existing, saved?.ignored.includes(owner) ?? false],
        ),
        { connected: Boolean(existing), login: existing?.login ?? null },
        !connect && !existing
          ? disconnected
          : owner === null && saved?.connections.length
            ? "Choose the GitHub owner to connect. Ask the client for a new request."
            : null,
        privateRevision("github", saved),
      );
    }

    if (change._tag === "ConnectTailscale" || change._tag === "DisconnectTailscale") {
      const saved = yield* lock
        ? tailscale.readForUpdate
        : SubscriptionRef.get(tailscale.connection);

      const connect = change._tag === "ConnectTailscale";

      return result(
        connect ? "Connect Tailscale" : "Disconnect Tailscale",
        "tailscale",
        privateRevision("tailscale", saved),
        { connected: saved !== null, ignored: saved?.ignored.length ?? 0 },
        !connect && !saved ? disconnected : null,
      );
    }

    if (change._tag === "ConnectSandboxes" || change._tag === "DisconnectSandboxes") {
      const provider =
        change._tag === "ConnectSandboxes"
          ? change.input.provider
          : change.input.disconnectProvider;

      const saved = yield* sandboxState(lock);
      const connection = saved.providers[SandboxProvider.literals.indexOf(provider)];
      const connected = Boolean(connection);
      const connect = change._tag === "ConnectSandboxes";

      return result(
        `${connect ? "Connect" : "Disconnect"} ${sandboxProviderNames[provider]}`,
        provider,
        privateRevision(provider, connection),
        { connected },
        !connect && !connected ? disconnected : null,
        privateRevision("sandboxes", saved),
      );
    }

    const state = yield* backupState(lock);
    const { settings, recipient } = state;
    const encrypted = recipient !== null;
    const running = (yield* SubscriptionRef.get(backups.progress)).running !== null;

    const backup = (name: string, problem: string | null = null) =>
      result(
        name,
        "backups",
        privateRevision("backups", state),
        {
          backups: publicPlan(settings),
          ...(state.savedPolicy && { savedPolicy: state.savedPolicy }),
          encrypted,
          ...(state.folder && { mounted: state.folder }),
        },
        problem,
      );

    const off = "Set up a backup destination first.";

    switch (change._tag) {
      case "SetBackupFolder":
        return backup("Back up to a mounted folder");
      case "SetBackupSchedule":
        return backup("Change the backup schedule", !settings && !state.folder ? off : null);
      case "DisableBackupFolder":
        return backup("Turn off folder backups", state.folder ? null : off);
      case "BackUpToFolder":
        return backup(
          "Back up to the folder",
          !state.folder
            ? off
            : (yield* SubscriptionRef.get(backups.folderProgress)).running
              ? "A folder backup is already running."
              : null,
        );
      case "SetBackups":
        return backup(
          "Save backup settings",
          !change.input.replaceKeys &&
            (!settings ||
              settings.endpoint !== new URL(change.input.endpoint).origin ||
              settings.bucket !== change.input.bucket ||
              settings.region !== change.input.region)
            ? "Set replaceKeys to true for a new destination. Enter both keys on the approval page."
            : null,
        );
      case "BackUpNow":
        return backup(
          "Back up now",
          !settings ? off : running ? "A backup is already running." : null,
        );
      case "TurnOffBackups":
        return backup(
          state.folder ? "Turn off bucket backups" : "Turn off backups",
          !settings ? "Backups are already off." : null,
        );
      case "ShowBackupKey":
        return backup("Show the backup key", encrypted ? null : "Encryption is off.");
      case "SetBackupEncryption":
        return backup(
          change.input.encrypted ? "Encrypt new backups" : "Stop encrypting new backups",
          change.input.encrypted === encrypted ? "Encryption already has this setting." : null,
        );
      default:
        return change satisfies never;
    }
  });

  return { admin, personal, inspect, sandboxState, backupState, privateRevision };
});
