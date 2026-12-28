import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryStorageUsage } from "@fleetfrog/protocol/dashboard/rpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";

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
