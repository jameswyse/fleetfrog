import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { OnlyWayToSignIn } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { lockoutReason } from "./lockoutReason.ts";
import { UserStore } from "./userStore.ts";

import type { AccountField } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { RecordChange } from "../settings/changeSettings.ts";

export const changeUsers = Effect.gen(function* () {
  const users = yield* UserStore;
  const auth = yield* AuthSettingsStore;
  const sessions = yield* DashboardSessions;
  const sql = yield* SqlClient.SqlClient;

  const describe = Effect.fnUntraced(function* (userId: UserId) {
    const { displayName, role } = yield* users.find(userId).pipe(Effect.flatMap(users.describe));

    return { userId, name: displayName, role };
  });

  return (
    actor: { readonly userId: UserId; readonly sessionHash: string } | null,
    record: RecordChange<never>,
  ) => {
    const changed = Effect.fnUntraced(function* (
      userId: UserId,
      fields: ReadonlyArray<AccountField>,
    ) {
      if (fields.length) {
        yield* record({ _tag: "AccountChanged", ...(yield* describe(userId)), fields });
      }
    });

    return {
      create: Effect.fnUntraced(function* (input: Parameters<typeof users.create>[0]) {
        const created = yield* users.create(input).pipe(Effect.flatMap(users.describe));
        const { id: userId, displayName: name, role } = created;
        yield* record({ _tag: "AccountCreated", userId, name, role });

        return created;
      }, sql.withTransaction),
      update: Effect.fnUntraced(function* (
        input: Omit<Parameters<typeof users.update>[0], "actorId">,
      ) {
        const fields = yield* users.update({ ...input, actorId: actor?.userId ?? null });
        yield* changed(input.userId, fields);

        if (fields.includes("Role")) {
          yield* sessions.endForUser(input.userId);
        }
      }, sql.withTransaction),
      password: Effect.fnUntraced(function* (userId: UserId, passwordHash: string) {
        yield* users.setPasswordHash({ userId, passwordHash });
        yield* changed(userId, ["Password"]);
        yield* sessions.endForUser(userId);
      }, sql.withTransaction),
      unlink: Effect.fnUntraced(function* (userId: UserId) {
        yield* sql`lock table settings,users in share row exclusive mode`;
        const account = yield* users.find(userId);

        if (account.tailscaleLogin === null) {
          return undefined;
        }

        const own = actor?.userId === userId ? actor : null;
        const settings = yield* auth.current;

        const reason =
          own && settings.tailscale
            ? lockoutReason(settings, account, "tailscale", { tailscaleAvailable: true })
            : null;

        if (reason !== null) {
          return yield* new OnlyWayToSignIn({ message: reason });
        }

        yield* users.unlinkTailscale(userId);
        yield* changed(userId, ["Tailscale"]);

        return yield* sessions.endForUser(userId, own ? { except: own.sessionHash } : undefined);
      }, sql.withTransaction),
      prepareRemoval: Effect.fnUntraced(function* (userId: UserId, requestId?: string) {
        const { name } = yield* describe(userId);

        return yield* users.prepareRemoval(
          userId,
          record({ _tag: "AccountDeleted", userId, name }).pipe(
            Effect.andThen(sessions.endForUser(userId)),
            Effect.andThen(
              requestId
                ? sql`update approval_requests set user_deleted=true where id=${requestId}`.pipe(
                    Effect.asVoid,
                  )
                : Effect.void,
            ),
          ),
          requestId,
        );
      }),
    };
  };
});
