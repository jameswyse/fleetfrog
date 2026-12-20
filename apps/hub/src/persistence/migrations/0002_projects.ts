import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const projects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table project_installation (
    id integer primary key check (id = 1),
    storage text not null
  )`;
  yield* sql`create table project_grants (
    id text primary key,
    owner text not null references users(id) on delete cascade,
    token_hash text not null unique,
    access text not null check (access in ('read','edit'))
  )`;
});
