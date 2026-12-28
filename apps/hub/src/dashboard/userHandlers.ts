import { Effect } from "effect";

import { CurrentViewer, UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { changeUsers } from "../auth/changeUsers.ts";
import { hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";

export const UserHandlers = UserRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
    const change = yield* changeUsers;
    const audit = yield* AuditLog;

    const edit = Effect.gen(function* () {
      const viewer = yield* CurrentViewer;
      const by = viewer._tag === "SignedIn" ? audit.person(viewer.userId) : Effect.succeed(null);

      return change(viewer._tag === "SignedIn" ? viewer : null, (event) =>
        by.pipe(Effect.flatMap((actor) => audit.record(event, actor))),
      );
    });

    return {
      WatchUsers: () => users.watch.pipe(streamStorage),
      CreateUser: ({ password, ...user }) =>
        Effect.gen(function* () {
          const passwordHash = password === null ? null : yield* hashPassword(password);

          return yield* (yield* edit).create({ ...user, passwordHash });
        }).pipe(rpcStorage),
      UpdateUser: (input) =>
        edit.pipe(
          Effect.flatMap((actions) => actions.update({ ...input, displayName: input.displayName })),
          rpcStorage,
        ),
      SetUserPassword: ({ userId, password }) =>
        Effect.gen(function* () {
          const hash = yield* hashPassword(password);
          yield* (yield* edit).password(userId, hash);
        }).pipe(rpcStorage),
      UnlinkTailscale: ({ userId }) =>
        edit.pipe(
          Effect.flatMap((actions) => actions.unlink(userId)),
          rpcStorage,
        ),
      DeleteUser: ({ userId }) =>
        edit.pipe(
          Effect.flatMap((actions) => actions.prepareRemoval(userId)),
          Effect.flatMap(({ finish }) => finish),
          Effect.scoped,
          rpcStorage,
        ),
    };
  }),
);
