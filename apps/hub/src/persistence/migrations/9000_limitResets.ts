import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const limitResets = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table limit_readings (
    owner text not null references users(id) on delete cascade,
    tool text not null,
    account text not null,
    reading_json text not null,
    primary key (owner,tool,account)
  )`;
  yield* sql`create table limit_resets (
    id uuid primary key,
    owner text not null references users(id) on delete cascade,
    tool text not null,
    account text not null,
    plan text,
    name text,
    minutes integer,
    used_percent double precision not null,
    kind text not null check (kind in ('scheduled','early','saved','unknown')),
    due_at timestamptz,
    last_read_at timestamptz not null,
    noticed_at timestamptz not null,
    check (noticed_at > last_read_at),
    check (due_at is not null or kind in ('saved','unknown'))
  )`;
  yield* sql`create index limit_resets_newest on limit_resets(owner,noticed_at)`;
});
