import { Effect, Option } from "effect";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { UserStore } from "./userStore.ts";

import type { NewAdmin } from "@fleetfrog/protocol/dashboard/auth";
import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";

type SignedIn = Extract<Viewer, { readonly _tag: "SignedIn" }>;

export const saveAdmin = Effect.fnUntraced(function* (
  {
    email,
    displayName,
    passwordHash,
  }: Omit<NewAdmin, "password"> & { readonly passwordHash: string },
  actor: SignedIn | null,
) {
  const users = yield* UserStore;
  const audit = yield* AuditLog;
  const existing = yield* users.findByEmail(email);

  if (Option.isNone(existing)) {
    const user = yield* users.create({ email, displayName, role: "admin", passwordHash });

    yield* audit.record(
      { _tag: "AccountCreated", userId: user.id, name: user.displayName, role: user.role },
      yield* audit.person(actor?.userId ?? user.id),
    );

    return user.id;
  }

  const userId = existing.value.id;

  const fields = yield* users.update({
    userId,
    email,
    displayName,
    role: "admin",
    actorId: actor?.userId ?? null,
  });

  yield* users.setPasswordHash({ userId, passwordHash });

  yield* audit.record(
    {
      _tag: "AccountChanged",
      userId,
      name: displayName,
      role: "admin",
      fields: [...fields, "Password"],
    },
    yield* audit.person(actor?.userId ?? userId),
  );

  yield* DashboardSessions.use((sessions) =>
    sessions.endForUser(userId, actor === null ? undefined : { except: actor.sessionHash }),
  );

  return userId;
});
