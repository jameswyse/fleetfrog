import { Duration, Effect, Option } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  AccountRpcs,
  InvalidImage,
  ManagedByProvider,
  NotSignedIn,
  TooManyAttempts,
  WrongPassword,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { LoginThrottle } from "../auth/loginThrottle.ts";
import { checkPassword, hashPassword } from "../auth/passwords.ts";
import { UserStore } from "../auth/userStore.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";

import type { UserNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import type { AccountField } from "@fleetfrog/protocol/domain/hubEvent";

import type { UserRecord } from "../auth/userStore.ts";

export const AccountHandlers = AccountRpcs.toLayer(
  Effect.gen(function* () {
    const users = yield* UserStore;
    const preferences = yield* PreferencesStore;
    const repositoryLayouts = yield* RepositoryLayoutStore;
    const auth = yield* AuthSettingsStore;
    const throttle = yield* LoginThrottle;
    const dashboardSessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const sql = yield* SqlClient.SqlClient;

    const recordOwnChange = Effect.fnUntraced(function* (
      { id, role }: UserRecord,
      field: AccountField,
    ) {
      const by = yield* audit.person(id);

      if (by !== null) {
        yield* audit.record({ _tag: "AccountChanged", ...by, role, fields: [field] }, by);
      }
    });

    const signedIn = Effect.gen(function* () {
      const viewer = yield* CurrentViewer;

      return viewer._tag === "SignedIn" ? viewer : yield* new NotSignedIn();
    });

    const missingUserAsSignedOut = <A, E, R>(effect: Effect.Effect<A, E | UserNotFound, R>) =>
      effect.pipe(Effect.catchTag("UserNotFound", () => Effect.fail(new NotSignedIn())));

    const ownRecord = signedIn.pipe(
      Effect.flatMap(({ userId }) => users.find(userId)),
      missingUserAsSignedOut,
    );

    return {
      UpdateProfile: ({ displayName }) =>
        Effect.gen(function* () {
          const record = yield* ownRecord;

          if ((yield* users.describe(record)).displayNameFromProvider) {
            return yield* new ManagedByProvider();
          }

          if (displayName !== record.displayName) {
            yield* users
              .setDisplayName({ userId: record.id, displayName })
              .pipe(
                Effect.andThen(recordOwnChange(record, "Name")),
                sql.withTransaction,
                missingUserAsSignedOut,
              );
          }

          return yield* ownRecord.pipe(Effect.flatMap(users.describe));
        }).pipe(rpcStorage),
      SetAvatar: ({ avatar }) =>
        Effect.gen(function* () {
          const record = yield* ownRecord;

          if ((yield* users.describe(record)).avatar._tag === "Provider") {
            return yield* new ManagedByProvider();
          }

          if (avatar !== null && !isSupportedImage(avatar)) {
            return yield* new InvalidImage();
          }

          yield* users.setAvatar({ userId: record.id, avatar }).pipe(missingUserAsSignedOut);

          return yield* ownRecord.pipe(Effect.flatMap(users.describe));
        }).pipe(rpcStorage),
      SetPreferences: ({ patch }) =>
        Effect.gen(function* () {
          if ((yield* CurrentViewer)._tag === "Anyone") {
            return yield* preferences.update(null, patch);
          }

          const record = yield* ownRecord;

          return yield* preferences.update(record.id, patch);
        }).pipe(rpcStorage),
      SetRepositoryLayout: ({ layout, revision }) =>
        Effect.gen(function* () {
          const userId = (yield* CurrentViewer)._tag === "Anyone" ? null : (yield* ownRecord).id;

          return { revision: yield* repositoryLayouts.save(userId, layout, revision) };
        }).pipe(rpcStorage),
      ChangePassword: ({ currentPassword, newPassword }) =>
        Effect.gen(function* () {
          const { sessionHash } = yield* signedIn;
          const record = yield* ownRecord;
          const attempt = { email: record.email, address: null };
          const wait = yield* throttle.reserve(attempt);

          if (Option.isSome(wait)) {
            return yield* new TooManyAttempts({
              retryAfterSeconds: Math.ceil(Duration.toSeconds(wait.value)),
            });
          }

          if (!(yield* checkPassword({ password: currentPassword, hash: record.passwordHash }))) {
            return yield* new WrongPassword();
          }

          yield* throttle.succeeded(attempt);

          const replacement = yield* hashPassword(newPassword);

          return yield* auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              if (!(yield* users.passwordIsCurrent(record))) {
                return yield* new WrongPassword();
              }

              yield* users
                .setPasswordHash({ userId: record.id, passwordHash: replacement })
                .pipe(
                  Effect.andThen(recordOwnChange(record, "Password")),
                  Effect.andThen(dashboardSessions.endForUser(record.id, { except: sessionHash })),
                  missingUserAsSignedOut,
                );

              return [undefined, latest] as const;
            }),
          );
        }).pipe(rpcStorage),
    };
  }),
);
