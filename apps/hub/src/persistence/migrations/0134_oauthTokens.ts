import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const oauthTokens = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants alter column token_hash drop not null`;
  yield* sql`create table oauth_tokens (
    owner text not null,
    grant_id text not null,
    client_hash text not null,
    access_hash text not null unique,
    refresh_hash text primary key,
    issued_at timestamptz not null default clock_timestamp(),
    access_version integer not null default 0,
    confirmed_at timestamptz,
    rotated_at timestamptz,
    retry_salt text,
    foreign key (owner, grant_id) references project_grants(owner,id) on delete cascade
  )`;
  yield* sql`create index oauth_tokens_grant on oauth_tokens(owner, grant_id, rotated_at)`;
  yield* sql`create unique index oauth_tokens_current on oauth_tokens(owner, grant_id) where rotated_at is null`;
});
