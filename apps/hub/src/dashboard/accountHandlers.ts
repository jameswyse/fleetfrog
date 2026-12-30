import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  AccountRpcs,
  InvalidImage,
  ManagedByProvider,
  NotSignedIn,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { preparePasswordChange } from "../auth/preparePasswordChange.ts";
import { UserStore } from "../auth/userStore.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import { connectedDevices, disconnectDevice } from "../mobile/connectedDevices.ts";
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
    const preparePassword = yield* preparePasswordChange;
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
      ListConnectedDevices: () =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          return viewer._tag === "SignedIn" ? yield* connectedDevices(viewer.userId) : [];
        }).pipe(rpcStorage),
      DisconnectDevice: ({ id }) =>
        Effect.gen(function* () {
          const { userId } = yield* signedIn;

          yield* disconnectDevice(userId, id);
        }).pipe(rpcStorage),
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

          const { save } = yield* preparePassword(
            record,
            sessionHash,
            currentPassword,
            newPassword,
            recordOwnChange(record, "Password"),
          );

          yield* auth.modifyEffect((latest) =>
            save.pipe(Effect.as([undefined, latest] as const), missingUserAsSignedOut),
          );
        }).pipe(rpcStorage),
    };
  }),
);
