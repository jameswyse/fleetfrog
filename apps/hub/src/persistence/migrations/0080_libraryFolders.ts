import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const libraryFolders = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table library_items
    add column folder text,
    add column pinned boolean not null default false`;
});
