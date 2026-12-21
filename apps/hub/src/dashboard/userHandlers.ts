import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentViewer, UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";

export const UserHandlers = UserRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
    const dashboardSessions = yield* DashboardSessions;
    const sql = yield* SqlClient.SqlClient;

    return {
      WatchUsers: () => users.watch.pipe(streamStorage),
      CreateUser: ({ password, ...user }) =>
        Effect.gen(function* () {
          const passwordHash = password === null ? null : yield* hashPassword(password);

          return yield* users
            .create({ ...user, passwordHash })
            .pipe(Effect.flatMap(users.describe));
        }).pipe(rpcStorage),
      UpdateUser: (update) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          return yield* users
            .update({ ...update, actorId: viewer._tag === "SignedIn" ? viewer.userId : null })
            .pipe(
              Effect.flatMap(({ roleChanged }) =>
                roleChanged ? dashboardSessions.endForUser(update.userId) : Effect.void,
              ),
              sql.withTransaction,
            );
        }).pipe(rpcStorage),
      SetUserPassword: ({ userId, password }) =>
        hashPassword(password).pipe(
          Effect.flatMap((hash) =>
            users
              .setPasswordHash({ userId, passwordHash: hash })
              .pipe(Effect.andThen(dashboardSessions.endForUser(userId)), sql.withTransaction),
          ),
          rpcStorage,
        ),
      DeleteUser: ({ userId }) =>
        users
          .remove(userId)
          .pipe(
            Effect.andThen(dashboardSessions.endForUser(userId)),
            sql.withTransaction,
            rpcStorage,
          ),
    };
  }),
);
