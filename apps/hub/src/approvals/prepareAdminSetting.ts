import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SettingRejected } from "@fleetfrog/protocol/dashboard/approvals";
import { Email, Password } from "@fleetfrog/protocol/domain/user";

import { AgentSessions } from "../agents/agentSessions.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { prepareProvider } from "../auth/changeProvider.ts";
import { changeUsers } from "../auth/changeUsers.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { lockoutReason } from "../auth/lockoutReason.ts";
import { hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { hubVersion } from "../hubBuild.ts";
import { HubConfig } from "../hubConfig.ts";
import { PairingOffers } from "../pairing/pairingOffers.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";

import type { AdminSetting } from "@fleetfrog/protocol/dashboard/adminSettings";
import type { ApprovalInput } from "@fleetfrog/protocol/dashboard/settingApproval";

import type { ProviderApproval } from "../auth/oidcSignIn.ts";
import type { Owner } from "../client/clientAuthenticationLive.ts";
import type { RecordChange } from "../settings/changeSettings.ts";

const reject = (message: string) => new SettingRejected({ message });

const password = Effect.fnUntraced(function* (input: ApprovalInput) {
  const value = input.credential && Redacted.value(input.credential);

  if (!Schema.is(Password)(value)) {
    return yield* reject("Enter a password of 8 to 256 characters.");
  }

  return yield* hashPassword(value);
});

export const prepareAdminSetting = Effect.gen(function* () {
  const changeAccount = yield* changeUsers;
  const accounts = yield* UserStore;
  const machines = yield* changeMachineSettings;
  const auth = yield* AuthSettingsStore;
  const sessions = yield* DashboardSessions;
  const agents = yield* AgentSessions;
  const feed = yield* FleetFeed;
  const sql = yield* SqlClient.SqlClient;
  const offers = yield* PairingOffers;
  const prepareOidc = yield* prepareProvider;
  const tailscaleAvailable = (yield* HubConfig).dashboardSocket !== null;

  return Effect.fnUntraced(function* (
    caller: Owner,
    change: AdminSetting,
    login: string | null,
    input: ApprovalInput,
    record: RecordChange<never>,
    approval: ProviderApproval,
  ) {
    const { owner, sessionHash } = caller;

    if (!sessionHash || caller.role !== "admin") {
      return yield* reject("Sign in as an admin.");
    }

    const actor = { userId: owner, sessionHash };
    const users = changeAccount(actor, record);
    const machine = machines(record);

    if (change._tag === "UpdateUser" || change._tag === "DemoteUser") {
      const { userId } = change.input;

      return {
        save: Effect.gen(function* () {
          const target = yield* accounts.find(userId);

          if (change._tag === "UpdateUser") {
            const shown = yield* accounts.describe(target);

            return yield* users.update({
              ...change.input,
              displayName: shown.displayNameFromProvider ? undefined : change.input.displayName,
              role: target.role,
            });
          }

          const email = yield* Schema.decodeEffect(Email)(target.email).pipe(
            Effect.mapError(() => reject("Check the email address in Users.")),
          );

          return yield* users.update({ userId, email, displayName: undefined, role: "user" });
        }),
      };
    }

    if (change._tag === "PairMachine" || change._tag === "ReconnectMachine") {
      if (!input.tokenHash) {
        return yield* reject("Create a new pairing code.");
      }

      const { activate, pairing } = yield* offers.prepare(
        change._tag === "PairMachine"
          ? { kind: "NewMachine", createdBy: owner, settings: change.input }
          : { kind: "KnownMachine", createdBy: owner, machineId: change.input.machineId },
        input.tokenHash,
      );

      return { save: sql.afterCommit(activate), pairing: { ...pairing, hubVersion } };
    }

    if (change._tag === "ChangeAgent") {
      return { save: Effect.void };
    }

    if (change._tag === "SetSessionCollection" || change._tag === "SetMachineSessions") {
      const { machineId } = change.input;

      const update =
        change._tag === "SetSessionCollection"
          ? machine.SetSessionCollection(change.input)
          : machine.SetMachineFeature({
              machineId,
              feature: "sessions",
              enabled: change.input.sessions,
            });

      return {
        save: update.pipe(
          Effect.andThen(
            sql.afterCommit(feed.invalidate.pipe(Effect.andThen(agents.reconfigure(machineId)))),
          ),
        ),
      };
    }

    switch (change._tag) {
      case "CreateUser": {
        const { setPassword, ...identity } = change.input;
        const passwordHash = setPassword ? yield* password(input) : null;

        return {
          save: users.create({ ...identity, passwordHash, role: "user" }).pipe(Effect.asVoid),
        };
      }

      case "SetUserPassword":
        return { save: users.password(change.input.userId, yield* password(input)) };
      case "DeleteUser":
        return {
          save: users
            .prepareRemoval(change.input.userId, input.id)
            .pipe(
              Effect.flatMap(({ finish }) =>
                sql.afterCommit(
                  finish.pipe(
                    Effect.catch((error) =>
                      Effect.logWarning("Could not finish removing a user.").pipe(
                        Effect.annotateLogs({ reason: error._tag }),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        };
      case "UnlinkTailscale":
        return { save: users.unlink(change.input.userId) };

      case "EnableTailscale": {
        if (!tailscaleAvailable || !login) {
          return yield* reject("Open this link through Tailscale Serve.");
        }

        return {
          save: auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              yield* accounts.linkTailscale({ userId: owner, login }).pipe(
                Effect.catchTags({
                  TailscaleLoginTaken: () =>
                    Effect.fail(reject("This Tailscale login belongs to another account.")),
                  LinkedToAnotherTailscaleLogin: () =>
                    Effect.fail(reject("Unlink your existing Tailscale login first.")),
                }),
              );
              yield* record({ _tag: "SignInMethodChanged", method: "tailscale", enabled: true });

              return [undefined, { ...latest, tailscale: true }] as const;
            }),
          ),
        };
      }

      case "EnablePasswords": {
        const passwordHash = yield* password(input);

        return {
          save: auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              yield* accounts.setPasswordHash({ userId: owner, passwordHash });
              const self = yield* accounts.find(owner).pipe(Effect.flatMap(accounts.describe));
              yield* record({
                _tag: "AccountChanged",
                userId: owner,
                name: self.displayName,
                role: self.role,
                fields: ["Password"],
              });
              yield* sessions.endForUser(owner, { except: sessionHash });
              yield* record({ _tag: "SignInMethodChanged", method: "passwords", enabled: true });

              return [undefined, { ...latest, passwords: true }] as const;
            }),
          ),
        };
      }

      case "DisableSignIn": {
        const method = change.input.disable;

        return {
          save: auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              const self = yield* accounts.find(owner);
              const reason = lockoutReason(latest, self, method, { tailscaleAvailable });

              if (reason !== null) {
                return yield* reject(reason);
              }

              yield* sessions.endOthers(sessionHash);
              yield* record({ _tag: "SignInMethodChanged", method, enabled: false });

              return [undefined, { ...latest, [method]: false }] as const;
            }),
          ),
        };
      }

      case "EnableGravatar":
        return { save: auth.update((latest) => ({ ...latest, gravatar: true })) };

      case "SetOidcSettings": {
        const { replaceSecret, ...settings } = change.input;

        if (replaceSecret && (!input.credential || !Redacted.value(input.credential))) {
          return yield* reject("Enter the client secret.");
        }

        const patch = {
          ...settings,
          ...(replaceSecret &&
            input.credential && {
              credentials: {
                issuerUrl: settings.issuerUrl,
                clientId: settings.clientId,
                clientSecret: input.credential,
              },
            }),
        };

        return yield* prepareOidc(patch, Effect.succeed(actor), record, approval);
      }

      default:
        return change satisfies never;
    }
  });
});
