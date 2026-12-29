import { Effect } from "effect";

import {
  CurrentViewer,
  Forbidden,
  LibrarySettingsRpcs,
  UserNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { LibrarySettingsStore, saveLibrarySettings } from "../settings/librarySettingsStore.ts";
import { libraryStorageByUser, readUsage } from "./libraryBytes.ts";

export const LibrarySettingsHandlers = LibrarySettingsRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* LibrarySettingsStore;
    const audit = yield* AuditLog;

    return {
      ReadLibraryStorage: ({ userId }) =>
        Effect.gen(function* () {
          const viewer = yield* CurrentViewer;

          if (viewer._tag !== "SignedIn" || (viewer.role !== "admin" && viewer.userId !== userId)) {
            return yield* new Forbidden();
          }

          const usage = (yield* libraryStorageByUser(userId)).get(userId);

          return usage ?? (yield* new UserNotFound({ userId }));
        }).pipe(rpcStorage),
      ReadLibraryUsage: () => readUsage.pipe(rpcStorage),
      SetLibrarySettings: ({ settings }) =>
        saveLibrarySettings(store, settings, (event) =>
          dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by))),
        ).pipe(rpcStorage),
    };
  }),
);
