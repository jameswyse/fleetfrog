import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const skillSources = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table skill_sources (
    owner text not null references users on delete cascade,
    repository text not null,
    path text not null,
    ref text not null,
    commit_id text not null,
    item_json text not null,
    published boolean not null default false,
    imported_at timestamptz not null default now(),
    primary key (owner,repository,path,ref,commit_id)
  )`;
});
