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

export const libraryStorageByUser = Effect.fnUntraced(function* (scope: UserId | "all") {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`select u.id, u.storage_allowance_bytes::float8 as "storageAllowanceBytes",
    coalesce(sum(f.size),0)::float8 as used
    from users u left join library_items i on i.owner=u.id
    left join library_versions v on v.item_id=i.id
    left join library_files f on f.save_id=v.save_id and f.received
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

const decodeUsed = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ used: Count })]));

export const readUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;

  const readFree = Effect.gen(function* () {
    const { claimed } = yield* readInstalled;

    return claimed ? (yield* storage.space).free : null;
  }).pipe(Effect.catchTag("LibraryUnavailable", () => Effect.succeed(null)));

  const status = yield* readStatus;

  const [{ used }] =
    yield* sql`select coalesce(sum(size),0)::float8 as used from library_files where received`.pipe(
      Effect.flatMap(decodeUsed),
    );

  return { ...status, used, free: status.unavailable === null ? yield* readFree : null };
});
