import { Effect, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryStorageUsage } from "@fleetfrog/protocol/library/libraryItem";

import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { readInstalled, whyUnavailable } from "./installedLibrary.ts";
import { LibraryStorage } from "./libraryStorage.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: UserId, ...LibraryStorageUsage.fields })),
);

const decodeUsed = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ used: Count })]));

export const storedFiles = (sql: SqlClient.SqlClient, uploads: "received" | "expected") => sql`(
    select distinct i.owner,s.folder,s.path,v.size from library_stored_files s
      join library_versions v on v.id=s.version_id join library_items i on i.id=v.item_id
    union all
    select u.owner,u.folder,f.path,f.size from library_uploads u
      join library_upload_files f on f.upload_id=u.id
    where ${uploads === "received" ? sql`f.received` : sql`f.same_as is null`}
  )`;

export const readStoredBytes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [{ used }] = yield* sql`select coalesce(sum(size),0)::float8 as used
    from ${storedFiles(sql, "received")} f`.pipe(Effect.flatMap(decodeUsed));

  return used;
});

export const libraryStorageByUser = Effect.fnUntraced(function* (scope: UserId | "all") {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`select u.id, u.storage_allowance_bytes::float8 as "storageAllowanceBytes",
    coalesce(sum(f.size),0)::float8 as used
    from users u left join ${storedFiles(sql, "received")} f on f.owner=u.id
    ${scope === "all" ? sql`` : sql`where u.id=${scope}`} group by u.id`.pipe(
    Effect.flatMap(decode),
  );

  return new Map(rows.map(({ id, ...usage }) => [id, usage]));
});

export const readStatus = Effect.gen(function* () {
  const { settings } = yield* LibrarySettingsStore;

  return {
    unavailable: yield* whyUnavailable,
    ...(yield* SubscriptionRef.get(settings)),
  };
});

export const readUsage = Effect.gen(function* () {
  const storage = yield* LibraryStorage;

  const readFree = Effect.gen(function* () {
    const { claimed } = yield* readInstalled;

    return claimed ? (yield* storage.space).free : null;
  }).pipe(Effect.catchTag("LibraryUnavailable", () => Effect.succeed(null)));

  const status = yield* readStatus;
  const used = yield* readStoredBytes;

  return { ...status, used, free: status.unavailable === null ? yield* readFree : null };
});
