import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const clientSignIns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants
    add column resource text,
    add column signed_in_through text,
    add column signed_in_at timestamptz,
    add check (num_nulls(resource, signed_in_through, signed_in_at) in (0, 3))`;
  yield* sql`create table client_sign_ins (
    code_hash text primary key,
    owner text not null references users(id) on delete cascade,
    grant_id text not null,
    client_id text not null,
    redirect_uri text not null,
    resource text not null,
    code_challenge text not null,
    label text not null,
    access text not null check (access in ('read','edit')),
    history_read boolean not null,
    expires_at timestamptz not null,
    redeemed boolean not null default false
  )`;
});
