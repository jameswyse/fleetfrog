import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const skillSourceChecks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table skill_source_checks (
    owner text not null references users on delete cascade,
    repository text not null,
    path text not null,
    ref text not null,
    commit_id text,
    failure text,
    checked_at timestamptz not null default now(),
    primary key (owner,repository,path,ref)
  )`;
});
