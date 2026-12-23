import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const projectDirectory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table users add column directory_revision integer not null default 0`;
  yield* sql`create table directory_groups (
    owner text not null references users(id) on delete cascade,
    id text not null,
    name text not null,
    color text,
    icon text,
    revision integer not null default 1,
    primary key (owner,id)
  )`;
  yield* sql`create unique index directory_group_name on directory_groups(owner,lower(name))`;
  yield* sql`create table project_appearance (
    owner text not null references users(id) on delete cascade,
    project_id text not null,
    group_id text,
    icon text,
    revision integer not null default 1,
    primary key (owner,project_id),
    foreign key (owner,group_id) references directory_groups(owner,id)
  )`;
});
