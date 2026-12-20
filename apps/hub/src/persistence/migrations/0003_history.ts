import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants add column history_read boolean not null default false`;
  yield* sql`create table history_access (
    id integer primary key check (id=1), quarantined boolean not null
  )`;
  yield* sql`insert into history_access values (1,false)`;
  yield* sql`create table history_sources (
    id uuid primary key, owner text not null references users(id) on delete cascade,
    machine text references machines(id) on delete set null,
    project text not null, folder text not null, conflicts text[] not null,
    active boolean not null default true
  )`;
  yield* sql`create unique index active_history_source on history_sources(owner,machine,project,folder) where active`;
  yield* sql`create table history_sessions (
    owner text not null references users(id) on delete cascade, session uuid not null,
    project text, source uuid, machine text,
    pieces integer not null default 0, chain text not null default '',
    events integer not null default 0, target integer not null default 0,
    pending integer not null default 0, purged boolean not null default false,
    primary key(owner,session),
    check (purged = (project is null))
  )`;
  yield* sql`create table history_parts (
    owner text not null, session uuid not null, piece integer not null, data text not null,
    primary key(owner,session,piece),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create table history_events (
    id bigint generated always as identity primary key,
    owner text not null, session uuid not null, ordinal integer not null,
    kind text not null, body text, details text not null,
    unique(owner,session,ordinal),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create index history_search on history_events using gin (body public.gin_trgm_ops)`;
  yield* sql`create index history_timeline on history_events(owner,id desc)`;
  yield* sql`create function purge_codex_session(account text, native_id uuid) returns void language plpgsql as $$
  begin
    insert into history_sessions(owner,session,purged) values(account,native_id,true)
    on conflict(owner,session) do update set purged=true,project=null,source=null,machine=null,
      pieces=0,chain='',events=0,target=0,pending=0;
    delete from history_parts where owner=account and session=native_id;
    delete from history_events where owner=account and session=native_id;
  end
  $$`;
});
