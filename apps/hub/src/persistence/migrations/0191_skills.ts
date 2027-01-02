import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const skills = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table skill_contents (
    owner text not null references users on delete cascade,
    checksum text not null,
    data bytea not null,
    published boolean not null default false,
    primary key (owner,checksum)
  )`;
  yield* sql`create table skill_versions (
    owner text not null references users on delete cascade,
    number integer not null,
    checksum text not null,
    items_json text not null,
    changed_json text not null,
    restored_from integer,
    requested_by text,
    published_at timestamptz not null default now(),
    primary key (owner,number)
  )`;
  yield* sql`create table skill_drafts (
    owner text not null references users on delete cascade,
    name text not null,
    item_json text,
    edited_by text,
    edited_at timestamptz not null default now(),
    primary key (owner,name)
  )`;
  yield* sql`alter table project_grants add column skills_edit boolean not null default false`;
});
