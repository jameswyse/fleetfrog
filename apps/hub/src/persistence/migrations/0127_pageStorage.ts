import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const pageStorage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table library_items add column page_storage text not null default '[]'
    check (octet_length(page_storage) <= 32768),
    add column page_storage_revision bigint not null default 0`;
});
