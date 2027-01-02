import { Effect, Schema, Struct, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { supports, supportsOperation } from "@fleetfrog/protocol/domain/agentFeature";
import { foldersOpenedBy, settingProblem } from "@fleetfrog/protocol/domain/agentSettings";
import { distinguishingPrefix } from "@fleetfrog/protocol/domain/distinguishingPrefix";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AgentSessions } from "../agents/agentSessions.ts";
import { manageAgent } from "../agents/manageAgent.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { prepareProviderIcon } from "../auth/changeProvider.ts";
import { lockoutReason } from "../auth/lockoutReason.ts";
import { ProviderIconStore } from "../auth/providerIconStore.ts";
import { describeUser, UserStore, type UserRecord } from "../auth/userStore.ts";
import { currentOrigin } from "../client/currentOrigin.ts";
import { settingsPage, revisionOf } from "../client/settingActions.ts";
import { HubConfig } from "../hubConfig.ts";
import { libraryStorageByUser } from "../library/libraryBytes.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { showUnseen } from "./untrustedText.ts";

import type { AdminSetting, AdminReview } from "@fleetfrog/protocol/dashboard/adminSettings";
import type { AuthSettings, UserId } from "@fleetfrog/protocol/domain/user";

import type { SettingAction } from "../client/settingActions.ts";
import type { MachineRecord } from "../machines/machineStore.ts";
import type { StorageError } from "../persistence/storageFailure.ts";
import type { Grant } from "./approvalRequests.ts";

export function machineSettings(machine: MachineRecord) {
  const { id, customName, customIcon, purpose, links, diskFigure, groupId } = machine;
  const { archiveFolder, features, sshName } = machine;

  return {
    machineId: id,
    name: machineLabel(machine),
    customName,
    includeInFleetStats: machine.includeInFleetStats,
    sshName,
    customIcon,
    purpose,
    links,
    diskFigure,
    groupId,
    archiveFolder,
    repos: features.repositories,
    sessions: features.sessions,
    sessionCollection: machine.sessionCollection,
    discoveryRoots: machine.discoveryRoots,
  };
}

const names = {
  CreateUser: "Add a user",
  UpdateUser: "Edit a user",
  DemoteUser: "Remove admin access",
  SetUserPassword: "Set a password",
  UnlinkTailscale: "Unlink Tailscale",
  DeleteUser: "Delete a user",
  EnablePasswords: "Turn on password sign-in",
  EnableTailscale: "Turn on Tailscale sign-in",
  DisableSignIn: "Turn off a sign-in method",
  SetOidcSettings: "Save OpenID Connect settings",
  EnableGravatar: "Show Gravatar pictures",
  PairMachine: "Pair a machine",
  ReconnectMachine: "Pair a machine again",
  ChangeAgent: "Change agent permissions",
  SetMachineSessions: "Change session collection",
  SetSessionCollection: "Change session collection",
} satisfies Record<AdminSetting["_tag"], string>;

const machineNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
);

const pairing = { command: "Only available on the approval page" };
type Review = Partial<Schema.Struct.Type<typeof AdminReview>> & { readonly connected?: boolean };

export const adminSettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* AuthSettingsStore;
  const users = yield* UserStore;
  const agents = yield* AgentSessions;
  const manage = yield* manageAgent;
  const machines = yield* MachineStore;
  const icons = yield* ProviderIconStore;
  const prepareIcon = yield* prepareProviderIcon;
  const tailscaleAvailable = (yield* HubConfig).dashboardSocket !== null;

  const state = Effect.gen(function* () {
    const settings = yield* auth.current;
    const records = yield* users.records;
    const icon = yield* SubscriptionRef.get(icons.current);

    return { settings, records, icon };
  });

  const visible = (record: UserRecord, settings: AuthSettings) => {
    const {
      id: userId,
      email,
      displayName,
      displayNameFromProvider,
      role,
      hasPassword,
      linkedToProvider,
      linkedToTailscale,
    } = describeUser(record, settings, { providerInUse: !auth.overridden && settings.provider });

    return {
      userId,
      storageAllowanceBytes: record.storageAllowanceBytes,
      email,
      displayName,
      displayNameFromProvider,
      role,
      hasPassword,
      linkedToProvider,
      linkedToTailscale,
    };
  };

  return (revision: (area: string, value: unknown) => string) => {
    const fingerprint = (area: string, s: Effect.Success<typeof state>) =>
      revision(area, [
        s.settings,
        s.icon,
        s.records.map(
          ({
            id,
            role,
            email,
            displayName,
            passwordHash,
            oidc,
            providerName,
            tailscaleLogin,
            storageAllowanceBytes,
          }) => [
            id,
            role,
            email,
            displayName,
            passwordHash,
            oidc,
            providerName,
            tailscaleLogin,
            storageAllowanceBytes,
          ],
        ),
      ]);

    const read = Effect.fnUntraced(function* (
      area: "users" | "sign-in" | "pairing",
      owner: UserId,
    ) {
      if (area === "pairing") {
        return settingsPage(area, pairing);
      }

      const saved = yield* state;
      const origin = yield* currentOrigin;
      const { passwords, provider, tailscale, oidc, gravatar } = saved.settings;

      const storage = area === "users" ? yield* libraryStorageByUser("all") : undefined;

      const current =
        area === "users"
          ? {
              self: owner,
              passwords,
              users: saved.records.map((record) => ({
                ...visible(record, saved.settings),
                storageUsedBytes: storage?.get(record.id)?.used ?? 0,
              })),
              manage: origin + "/settings/authentication/users",
            }
          : {
              passwords,
              provider,
              tailscale,
              tailscaleAvailable,
              gravatar,
              icon: saved.icon,
              oidc: oidc && Struct.omit(oidc, ["clientSecret"]),
              authentication: origin + "/settings/authentication",
              providerSettings: origin + "/settings/authentication/oidc",
              redirectUri: origin + "/auth/oidc/callback",
            };

      return settingsPage(area, current, fingerprint(area, saved));
    });

    const inspect = Effect.fnUntraced(function* (
      owner: UserId,
      change: AdminSetting,
      lock?: "forDecision",
    ) {
      const name = names[change._tag];

      const result = (
        target: string,
        version: string,
        values: Review = {},
        problem: string | null = null,
        facts: unknown = version,
      ) => ({ name, target, revision: version, values, problem, facts });

      if (change._tag === "PairMachine") {
        return result(revisionOf("new", change.input), revisionOf("pairing", pairing));
      }

      if (
        change._tag === "ReconnectMachine" ||
        change._tag === "ChangeAgent" ||
        change._tag === "SetMachineSessions" ||
        change._tag === "SetSessionCollection"
      ) {
        const { machineId } = change.input;

        const machine = yield* (
          lock ? machines.findForChange(machineId) : machines.find(machineId)
        ).pipe(Effect.catchTag("MachineNotFound", () => Effect.succeed(null)));

        if (!machine) {
          return result(machineId, "", {}, "Choose a machine that's still in FleetFrog.");
        }

        const { features, discoveryRoots, sessionCollection } = machine;

        const label = showUnseen(machineLabel(machine));

        const labels =
          yield* sql`select id,coalesce(custom_name,info_json::json->>'prettyName',info_json::json->>'hostname') as name from machines`.pipe(
            Effect.flatMap(machineNames),
          );

        const hint = distinguishingPrefix(
          machineId,
          labels.filter((m) => showUnseen(m.name) === label),
        );

        const host = {
          name: hint ? label + " (" + hint + ")" : label,
          features,
          discoveryRoots,
          sessionCollection,
        };

        const version = revisionOf("machines", machineSettings(machine));

        if (change._tag === "ChangeAgent") {
          const { revision: expected, operation } = change.input;
          const caps = (yield* agents.online).get(machineId)?.capabilities;

          const problem = supportsOperation(machine, operation)
            ? settingProblem(caps, expected, operation)
            : "The agent on this machine doesn't have this setting.";

          const facts = [host, machine.pairedAt, expected, operation];
          const target = machineId + "/" + revisionOf("ChangeAgent", change.input);

          const opened = problem || lock ? undefined : foldersOpenedBy(operation, caps);

          if (opened) {
            const folders = yield* manage(
              { machineId, revision: expected, operation: { _tag: "Folders" } },
              owner,
            );

            const transferFolders = (folders.folders?.[opened.list] ?? [])
              .filter((path) => path !== opened.added)
              .map(showUnseen);

            return result(
              target,
              version,
              { host, transferFolders },
              folders.problem ??
                (transferFolders.length || opened.added
                  ? null
                  : "Add a folder on the machine first."),
              facts,
            );
          }

          return result(target, version, { host }, problem, facts);
        }

        const unsupported =
          change._tag === "SetMachineSessions" &&
          change.input.sessions &&
          !supports(machine, "sessions");

        const same =
          change._tag === "SetMachineSessions"
            ? machine.chosenFeatures.sessions === change.input.sessions
            : change._tag === "SetSessionCollection" &&
              sessionCollection.some(
                (c) => c.tool === change.input.tool && c.enabled === change.input.enabled,
              );

        return result(
          change._tag === "SetSessionCollection" ? machineId + "/" + change.input.tool : machineId,
          version,
          { host },
          unsupported
            ? "The agent on this machine doesn't collect sessions."
            : same
              ? "Collection already has this setting."
              : null,
          [host, machine.pairedAt],
        );
      }

      if (lock) {
        yield* sql`lock table settings,users in share row exclusive mode`;
      }

      const saved = yield* state;
      const { settings, records } = saved;
      const self = records.find((r) => r.id === owner);

      if (self?.role !== "admin") {
        return yield* new Denied();
      }

      const usersRevision = fingerprint("users", saved);
      const signInRevision = fingerprint("sign-in", saved);

      if (change._tag === "CreateUser") {
        const taken = records.some((r) => r.email === change.input.email);
        const needsPassword = settings.passwords && !change.input.setPassword;

        const problem = needsPassword
          ? "Set setPassword to true so the admin can enter a password."
          : null;

        return result(
          revision("create", change.input.email),
          usersRevision,
          {},
          taken ? "A user already has this email address." : problem,
          [taken, needsPassword],
        );
      }

      if (
        change._tag === "UpdateUser" ||
        change._tag === "DemoteUser" ||
        change._tag === "DeleteUser" ||
        change._tag === "UnlinkTailscale" ||
        change._tag === "SetUserPassword"
      ) {
        const { userId } = change.input;
        const target = records.find((r) => r.id === userId);

        if (!target) {
          return result(userId, usersRevision, {}, "This user no longer exists.");
        }

        const user = visible(target, settings);
        let problem = null;

        if (change._tag === "DeleteUser" && userId === owner) {
          problem = "You can't delete your own account.";
        }

        if (change._tag === "DemoteUser") {
          if (userId === owner) {
            problem = "You can't change your own role.";
          } else if (user.role !== "admin") {
            problem = "This user isn't an admin.";
          } else if (settings.provider && settings.oidc?.adminGroup) {
            problem = "The sign-in provider manages roles.";
          }
        }

        if (
          change._tag === "UpdateUser" &&
          records.some((r) => r.id !== userId && r.email === change.input.email)
        ) {
          problem = "A user already has this email address.";
        }

        if (change._tag === "UpdateUser") {
          if (user.role === "admin" && change.input.email !== user.email) {
            problem = "Change an admin’s email in Settings → Users.";
          } else if (
            user.displayNameFromProvider &&
            change.input.displayName !== undefined &&
            change.input.displayName !== user.displayName
          ) {
            problem = "The sign-in provider manages this name.";
          }
        }

        if (change._tag === "UnlinkTailscale") {
          if (!user.linkedToTailscale) {
            problem = "Tailscale isn't linked.";
          } else if (userId === owner && settings.tailscale) {
            problem = lockoutReason(settings, self, "tailscale", { tailscaleAvailable });
          }
        }

        return result(userId, usersRevision, { user }, problem, [
          user,
          target.passwordHash,
          target.oidc,
          target.tailscaleLogin,
          target.displayName,
          settings.provider && settings.oidc?.adminGroup,
        ]);
      }

      const signIn = (problem: string | null, values: Review = {}) =>
        result(change._tag, signInRevision, values, problem);

      switch (change._tag) {
        case "EnableTailscale":
          return signIn(
            !tailscaleAvailable
              ? "Set up Tailscale Serve first."
              : settings.tailscale
                ? "Tailscale sign-in is already on."
                : null,
            { user: visible(self, settings) },
          );
        case "EnablePasswords":
          return signIn(settings.passwords ? "Password sign-in is already on." : null, {
            user: visible(self, settings),
          });

        case "DisableSignIn": {
          const method = change.input.disable;

          return result(
            method,
            signInRevision,
            { connected: settings[method] },
            !settings[method]
              ? "This method is already off."
              : lockoutReason(settings, self, method, { tailscaleAvailable }),
          );
        }

        case "EnableGravatar":
          return result(
            "gravatar",
            signInRevision,
            {},
            settings.gravatar ? "Gravatar is already on." : null,
            settings.gravatar,
          );

        case "SetOidcSettings": {
          const old = settings.oidc;
          const next = change.input;

          const identityChanged =
            !old || old.issuerUrl !== next.issuerUrl || old.clientId !== next.clientId;

          const accessChanged =
            identityChanged || next.replaceSecret || old.requiredGroup !== next.requiredGroup;

          const problem =
            identityChanged && !next.replaceSecret
              ? "Set replaceSecret to true so the admin can enter a new client secret."
              : settings.provider && accessChanged
                ? lockoutReason(settings, self, "provider", { tailscaleAvailable })
                : null;

          return result(
            change._tag,
            signInRevision,
            {
              provider: old && Struct.omit(old, ["clientSecret"]),
              ...((!settings.provider || accessChanged) && {
                providerSignIn: settings.provider ? ("Replace" as const) : ("Enable" as const),
              }),
            },
            problem,
            [old, settings.provider, problem],
          );
        }

        default:
          return change satisfies never;
      }
    });

    const direct = Effect.fnUntraced(function* (
      action: Extract<SettingAction, { _tag: "SetProviderIcon" | "DisableGravatar" }>,
      version: string,
      caller: Grant,
      note: (setting: "providerIcon" | "gravatar") => Effect.Effect<void, StorageError>,
    ) {
      const icon =
        action._tag === "SetProviderIcon"
          ? yield* prepareIcon(
              action.input.providerIcon === null
                ? null
                : Buffer.from(action.input.providerIcon, "base64"),
            ).pipe(
              Effect.catchTag("InvalidIcon", () =>
                Effect.fail(
                  new InvalidAction({ reason: "Choose a supported icon up to 256 KiB." }),
                ),
              ),
            )
          : null;

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`lock table settings in share row exclusive mode`;
          yield* caller.settings;

          if (version !== fingerprint("sign-in", yield* state)) {
            return yield* new ActionChanged();
          }

          if (icon) {
            yield* note("providerIcon");

            return yield* icon.save;
          } else {
            yield* auth.update((latest) => ({ ...latest, gravatar: false }));

            return yield* note("gravatar");
          }
        }),
      );
    });

    return { read, inspect, direct };
  };
});
