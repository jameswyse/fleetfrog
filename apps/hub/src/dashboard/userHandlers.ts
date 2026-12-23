import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentViewer, UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

import type { AccountField } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export const UserHandlers = UserRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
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
