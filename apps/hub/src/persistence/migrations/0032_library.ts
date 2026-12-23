import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const library = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table library_storage (
    id integer primary key check (id=1),
    installation uuid not null default gen_random_uuid(),
    claimed boolean not null default false,
    sweeps integer not null default 0
  )`;
  yield* sql`insert into library_storage(id) values (1)`;

  yield* sql`create table library_items (
    id uuid primary key default gen_random_uuid(),
    owner text not null references users on delete cascade,
    project_id text,
    title text not null,
    last_version integer not null default 0,
    created_at timestamptz not null default clock_timestamp(),
    trashed_at timestamptz,
    foreign key (owner,project_id) references projects on delete set null (project_id)
  )`;
  yield* sql`create index library_owner on library_items(owner,project_id)`;

  yield* sql`create table library_versions (
    save_id uuid primary key,
    item_id uuid not null references library_items on delete cascade,
    folder uuid not null unique default gen_random_uuid(),
    number integer,
    expected integer not null,
    request text not null,
    new_title text,
    kind text,
    lead integer,
    saved_by text,
    token_hash text unique,
    expires_at timestamptz,
    started_at timestamptz not null default clock_timestamp(),
    saved_at timestamptz,
    trashed_at timestamptz,
    unique (item_id,number),
    check (case when number is null
      then token_hash is not null and expires_at is not null and saved_at is null and trashed_at is null
      else token_hash is null and saved_at is not null and kind is not null and lead is not null end)
  )`;

  yield* sql`create table library_files (
    save_id uuid not null references library_versions on delete cascade,
    position integer not null,
    path text not null,
    size bigint not null,
    sha256 text,
    received boolean not null default false,
    missing boolean not null default false,
    body text,
    primary key (save_id,position),
    unique (save_id,path),
    check (sha256 is not null or not received)
  )`;
  yield* sql`create index library_search on library_files using gin (body public.gin_trgm_ops)`;

  yield* sql`create table library_previews (
    save_id uuid primary key references library_versions on delete cascade,
    media_type text not null,
    data bytea not null
  )`;

  yield* sql`create table library_removals (
    folder uuid primary key,
    item_id uuid not null
  )`;

  yield* sql`create function queue_library_removal() returns trigger language plpgsql as $$
  begin
    insert into library_removals(folder,item_id) values (old.folder,old.item_id);
    return null;
  end
  $$`;
  yield* sql`create trigger library_version_removed after delete on library_versions
    for each row execute function queue_library_removal()`;

  yield* sql`alter table settings add column library_json text`;
});
