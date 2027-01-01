import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const libraryIcons = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table library_items add column icon text`;
  yield* sql`create table library_icons (
    owner text not null references users on delete cascade,
    sha256 text not null,
    data bytea not null,
    primary key (owner,sha256)
  )`;
});
