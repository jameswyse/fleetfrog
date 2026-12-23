import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibrarySettingsRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Count } from "@fleetfrog/protocol/domain/count";

import { AuditLog } from "../activity/auditLog.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { readInstalled } from "./installedLibrary.ts";
import { readStatus } from "./libraryHandlers.ts";
import { LibraryStorage } from "./libraryStorage.ts";

const decodeUsed = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ used: Count })]));

export const LibrarySettingsHandlers = LibrarySettingsRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* LibrarySettingsStore;
    const storage = yield* LibraryStorage;
    const audit = yield* AuditLog;

    const readFree = Effect.gen(function* () {
      const { claimed } = yield* readInstalled;

      return claimed ? (yield* storage.space).free : null;
    }).pipe(Effect.catchTag("LibraryUnavailable", () => Effect.succeed(null)));

    return {
      ReadLibraryUsage: () =>
        Effect.gen(function* () {
          const status = yield* readStatus;

          const [{ used }] =
            yield* sql`select coalesce(sum(size),0)::float8 as used from library_files where received`.pipe(
              Effect.flatMap(decodeUsed),
            );

          return { ...status, used, free: status.unavailable === null ? yield* readFree : null };
        }).pipe(rpcStorage),
      SetLibrarySettings: ({ settings }) =>
        store
          .update(settings, (applied) =>
            dashboardActor.pipe(
              Effect.flatMap((by) =>
                audit.record({ _tag: "LibrarySettingsChanged", ...applied }, by),
              ),
            ),
          )
          .pipe(rpcStorage),
    };
  }),
);
