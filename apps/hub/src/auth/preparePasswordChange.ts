import { Effect } from "effect";

import { WrongPassword } from "@fleetfrog/protocol/dashboard/rpcs";

import { confirmPassword } from "./confirmPassword.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { LoginThrottle } from "./loginThrottle.ts";
import { hashPassword } from "./passwords.ts";
import { UserStore, type UserRecord } from "./userStore.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

export const preparePasswordChange = Effect.gen(function* () {
  const users = yield* UserStore;
  const throttle = yield* LoginThrottle;
  const dashboardSessions = yield* DashboardSessions;

  return Effect.fnUntraced(function* (
    record: UserRecord,
    sessionHash: string,
    currentPassword: string,
    newPassword: string,
    recordChange: Effect.Effect<void, StorageError>,
  ) {
    yield* confirmPassword(record, currentPassword).pipe(
      Effect.provideService(LoginThrottle, throttle),
    );
    const replacement = yield* hashPassword(newPassword);

    return {
      save: Effect.gen(function* () {
        if (!(yield* users.passwordIsCurrent(record))) {
          return yield* new WrongPassword();
        }

        yield* users.setPasswordHash({ userId: record.id, passwordHash: replacement });
        yield* recordChange;

        return yield* dashboardSessions.endForUser(record.id, { except: sessionHash });
      }),
    };
  });
});
