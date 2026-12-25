import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentViewer, OnlyWayToSignIn, UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { lockoutReason } from "../auth/lockoutReason.ts";
import { hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

import type { AccountField } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export const UserHandlers = UserRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
    const auth = yield* AuthSettingsStore;
    const dashboardSessions = yield* DashboardSessions;
    const sql = yield* SqlClient.SqlClient;
    const audit = yield* AuditLog;

    const describe = Effect.fnUntraced(function* (userId: UserId) {
      const { displayName, role } = yield* users.find(userId).pipe(Effect.flatMap(users.describe));

      return { userId, name: displayName, role };
    });

    const recordChange = Effect.fnUntraced(function* (
      userId: UserId,
      fields: ReadonlyArray<AccountField>,
    ) {
      if (fields.length === 0) {
        return;
      }

      const by = yield* dashboardActor;

      yield* audit.record({ _tag: "AccountChanged", ...(yield* describe(userId)), fields }, by);
    });

    return {
      WatchUsers: () => users.watch.pipe(streamStorage),
      CreateUser: ({ password, ...user }) =>
        Effect.gen(function* () {
          const passwordHash = password === null ? null : yield* hashPassword(password);

          return yield* Effect.gen(function* () {
            const created = yield* users
              .create({ ...user, passwordHash })
              .pipe(Effect.flatMap(users.describe));

            const { id: userId, displayName: name, role } = created;
            yield* audit.record(
              { _tag: "AccountCreated", userId, name, role },
              yield* dashboardActor,
            );

            return created;
          }).pipe(sql.withTransaction);
        }).pipe(rpcStorage),
      UpdateUser: (update) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          return yield* users
            .update({ ...update, actorId: viewer._tag === "SignedIn" ? viewer.userId : null })
            .pipe(
              Effect.tap((fields) => recordChange(update.userId, fields)),
              Effect.flatMap((fields) =>
                fields.includes("Role") ? dashboardSessions.endForUser(update.userId) : Effect.void,
              ),
              sql.withTransaction,
            );
        }).pipe(rpcStorage),
      SetUserPassword: ({ userId, password }) =>
        hashPassword(password).pipe(
          Effect.flatMap((hash) =>
            users
              .setPasswordHash({ userId, passwordHash: hash })
              .pipe(
                Effect.andThen(recordChange(userId, ["Password"])),
                Effect.andThen(dashboardSessions.endForUser(userId)),
                sql.withTransaction,
              ),
          ),
          rpcStorage,
        ),
      UnlinkTailscale: ({ userId }) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;
          const account = yield* users.find(userId);

          if (account.tailscaleLogin === null) {
            return undefined;
          }

          const own = viewer._tag === "SignedIn" && viewer.userId === userId ? viewer : null;
          const settings = yield* auth.current;

          const reason =
            own !== null && settings.tailscale
              ? lockoutReason(settings, account, "tailscale", { tailscaleAvailable: true })
              : null;

          if (reason !== null) {
            return yield* new OnlyWayToSignIn({ message: reason });
          }

          yield* users.unlinkTailscale(userId);
          yield* recordChange(userId, ["Tailscale"]);

          return yield* dashboardSessions.endForUser(
            userId,
            own === null ? undefined : { except: own.sessionHash },
          );
        }).pipe(sql.withTransaction, rpcStorage),
      DeleteUser: ({ userId }) =>
        Effect.gen(function* () {
          const by = yield* dashboardActor;
          const { name } = yield* describe(userId);

          yield* users.remove(
            userId,
            audit
              .record({ _tag: "AccountDeleted", userId, name }, by)
              .pipe(Effect.andThen(dashboardSessions.endForUser(userId))),
          );
        }).pipe(rpcStorage),
    };
  }),
);
