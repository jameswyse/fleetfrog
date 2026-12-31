import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";

import { describeFiles } from "../../library/saveContents.ts";
import { planTree, type PlannedVersion } from "./0174_libraryTree.plan.ts";

const rowsPerInsert = 5000;

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      owner: Schema.String,
      project: Schema.NullOr(Schema.String),
      title: Schema.String,
      folder: Schema.NullOr(Schema.String),
      current: Schema.Boolean,
    }),
  ),
);

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      save: Schema.String,
      item: Schema.String,
      number: Schema.NullOr(Schema.Int),
      kind: Schema.NullOr(Schema.String),
      lead: Schema.NullOr(Schema.Int),
      trashed: Schema.Boolean,
    }),
  ),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      save: Schema.String,
      position: Schema.Int,
      path: Schema.String,
      sha256: Schema.NullOr(Schema.String),
      missing: Schema.Boolean,
    }),
  ),
);

const decodeBody = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ body: Schema.NullOr(Schema.String) })]),
);

const createTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table library_items (
    id uuid primary key default gen_random_uuid(),
    owner text not null references users on delete cascade,
    parent_id uuid references library_items on delete cascade,
    project_id text,
    is_folder boolean not null,
    name text,
    name_key text,
    description text,
    pinned boolean not null default false,
    keep_together boolean not null default false,
    opens_to uuid references library_items on delete set null,
    page_storage text not null default '[]' check (octet_length(page_storage) <= 32768),
    page_storage_revision bigint not null default 0,
    last_version integer not null default 0,
    created_at timestamptz not null default clock_timestamp(),
    changed_at timestamptz not null default clock_timestamp(),
    opened_at timestamptz,
    opened_in text check (opened_in in ('dashboard','chat')),
    archived_at timestamptz,
    trashed_at timestamptz,
    released boolean not null default false,
    last_folder uuid,
    left_out_of uuid,
    foreign key (owner,project_id) references projects,
    constraint library_items_folder_only check (
      is_folder or (project_id is null and not keep_together and opens_to is null)),
    constraint library_items_project_folder check (project_id is null or (
      parent_id is null and not keep_together and archived_at is null and trashed_at is null)),
    constraint library_items_named check (
      (name is null)=(project_id is not null) and (name is null)=(name_key is null)),
    constraint library_items_in_folder check (is_folder or parent_id is not null
      or archived_at is not null or trashed_at is not null or released),
    constraint library_items_opened check ((opened_at is null)=(opened_in is null))
  )`;

  const current = sql`archived_at is null and trashed_at is null and not released`;
  yield* sql`create unique index library_items_name on library_items(parent_id,name_key)
    where ${current}`;
  yield* sql`create unique index library_items_top_name on library_items(owner,name_key)
    where parent_id is null and ${current}`;
  yield* sql`create unique index library_items_project on library_items(owner,project_id)
    where project_id is not null`;
  yield* sql`create index library_items_parent on library_items(parent_id)`;
  yield* sql`create index library_items_folders on library_items(owner) where is_folder`;
  yield* sql`create index library_items_opens_to on library_items(opens_to)
    where opens_to is not null`;

  yield* sql`create table library_changes (
    id uuid primary key,
    owner text not null references users on delete cascade,
    sequence bigint not null unique generated always as identity,
    kind text not null check (kind in ('save','organize','undo')),
    at timestamptz not null default clock_timestamp(),
    started_at timestamptz not null default clock_timestamp(),
    note text,
    request text not null,
    item_id uuid,
    saved_files uuid[],
    undoes uuid references library_changes on delete set null,
    saved_by text,
    reported_origin jsonb,
    writer_searched boolean not null default false,
    written_text text,
    written_pattern text
  )`;
  yield* sql`create index library_changes_owner on library_changes(owner,sequence desc)`;
  yield* sql`create index library_changes_by_start on library_changes(started_at)`;
  yield* sql`create index library_changes_undoes on library_changes(undoes)
    where undoes is not null`;

  yield* sql`create table library_change_steps (
    change_id uuid not null references library_changes on delete cascade,
    position integer not null,
    item_id uuid references library_items on delete set null,
    name text not null,
    project_before text,
    before jsonb,
    after jsonb not null,
    primary key (change_id,position)
  )`;
  yield* sql`create index library_change_steps_item on library_change_steps(item_id)`;

  yield* sql`create table library_versions (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references library_items on delete cascade,
    change_id uuid not null references library_changes,
    number integer not null,
    kind text not null,
    lead integer,
    path text,
    size bigint,
    sha256 text,
    body text,
    visible_text text,
    missing boolean not null default false,
    trashed_at timestamptz,
    released boolean not null default false,
    unique (item_id,number),
    constraint library_versions_file check (
      (path is null)=(size is null) and (path is null)=(sha256 is null)
      and (path is not null or (body is null and visible_text is null)))
  )`;
  yield* sql`create index library_versions_change on library_versions(change_id)`;
  yield* sql`create index library_versions_sha256 on library_versions(sha256)`;
  yield* sql`create index library_versions_text on library_versions
    using gin ((coalesce(visible_text,body) collate pg_c_utf8) public.gin_trgm_ops) with (fastupdate=off)`;

  yield* sql`create table library_folder_files (
    version_id uuid not null references library_versions on delete cascade,
    position integer not null,
    path text not null,
    file_id uuid references library_items on delete set null,
    file_version_id uuid references library_versions on delete set null,
    primary key (version_id,position),
    unique (version_id,path)
  )`;
  yield* sql`create index library_folder_files_file on library_folder_files(file_id)`;
  yield* sql`create index library_folder_files_version on library_folder_files(file_version_id)`;

  yield* sql`create table library_stored_files (
    folder uuid not null,
    path text not null,
    item_id uuid not null,
    version_id uuid not null references library_versions on delete cascade,
    primary key (version_id,folder,path)
  )`;
  yield* sql`create index library_stored_files_place on library_stored_files(folder,path)`;

  yield* sql`create table library_previews (
    version_id uuid primary key references library_versions on delete cascade,
    media_type text not null,
    data bytea not null
  )`;

  yield* sql`create function forget_library_preview() returns trigger language plpgsql as $$
  begin
    delete from library_previews where version_id=new.version_id;
    return null;
  end
  $$`;
  yield* sql`create trigger library_listed_file_erased
    after update of file_version_id on library_folder_files
    for each row when (new.file_version_id is null) execute function forget_library_preview()`;

  yield* sql`create table library_uploads (
    id uuid primary key,
    owner text not null references users on delete cascade,
    item_id uuid not null,
    folder uuid not null unique default gen_random_uuid(),
    plan jsonb not null,
    request text not null,
    saved_by text,
    reported_origin jsonb,
    token_hash text not null unique,
    started_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null
  )`;
  yield* sql`create table library_upload_files (
    upload_id uuid not null references library_uploads on delete cascade,
    position integer not null,
    path text not null,
    size bigint not null,
    sha256 text,
    received boolean not null default false,
    same_as uuid references library_versions on delete set null,
    body text,
    visible_text text,
    primary key (upload_id,position),
    unique (upload_id,path),
    check (sha256 is not null or not received)
  )`;

  yield* sql`create table library_archives (
    item_id uuid primary key references library_items on delete cascade,
    id uuid not null unique default gen_random_uuid(),
    archived_by text,
    reason text,
    replaced_by uuid references library_items on delete set null,
    writer_searched boolean not null default false,
    reported_origin jsonb,
    check (replaced_by<>item_id)
  )`;
  yield* sql`create index library_archives_replacement on library_archives(replaced_by)`;

  yield* sql`create table library_comments (
    id uuid primary key,
    item_id uuid not null references library_items on delete cascade,
    version integer,
    text text not null,
    written_at timestamptz not null default clock_timestamp(),
    written_by text,
    reported_origin jsonb,
    writer_searched boolean not null default false,
    edited_at timestamptz,
    resolved_at timestamptz
  )`;
  yield* sql`create index library_comments_item on library_comments(item_id,written_at)`;

  yield* sql`create table library_removals (
    id bigint primary key generated always as identity,
    item_id uuid not null,
    folder uuid not null,
    path text
  )`;
});

const watchForRemovals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create function queue_library_file_removal() returns trigger language plpgsql as $$
  begin
    insert into library_removals(item_id,folder,path) select old.item_id,old.folder,old.path
      where not exists (select 1 from library_stored_files where folder=old.folder and path=old.path);
    return null;
  end
  $$`;
  yield* sql`create trigger library_stored_file_removed after delete on library_stored_files
    for each row execute function queue_library_file_removal()`;

  yield* sql`create function queue_library_upload_removal() returns trigger language plpgsql as $$
  begin
    insert into library_removals(item_id,folder) select old.item_id,old.folder
      where not exists (select 1 from library_stored_files where folder=old.folder);
    return null;
  end
  $$`;
  yield* sql`create trigger library_upload_removed after delete on library_uploads
    for each row execute function queue_library_upload_removal()`;
});

const readPlan = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const items = yield* sql`select i.id,i.owner,i.project_id as project,i.title,
      case when i.project_id is not null then i.folder end as folder,
      i.trashed_at is null and a.item_id is null as current
    from old_library_items i left join old_library_archives a on a.item_id=i.id
    where i.last_version>0
    order by (select max(saved_at) from old_library_versions v
      where v.item_id=i.id and v.trashed_at is null) desc nulls last,i.id`.pipe(
    Effect.flatMap(decodeItems),
  );

  const versions = yield* sql`select save_id as save,item_id as item,number,kind,lead,
      trashed_at is not null as trashed
    from old_library_versions`.pipe(Effect.flatMap(decodeVersions));

  const files = yield* sql`select save_id as save,position,path,sha256,missing
    from old_library_files order by save_id,position`.pipe(Effect.flatMap(decodeFiles));

  return planTree(items, versions, files);
});

const isMarkdown = (path: string) => mediaTypeOf(path) === "text/markdown";

const describeVersion = Effect.fnUntraced(function* (version: PlannedVersion) {
  const { id, path, save, position } = version;

  if (id === save) {
    return { ...version, kind: null };
  }

  const sql = yield* SqlClient.SqlClient;

  const { kind } = yield* describeFiles([path], null, () =>
    isMarkdown(path)
      ? sql`select body from old_library_files
          where save_id=${save} and position=${position}`.pipe(
          Effect.flatMap(decodeBody),
          Effect.map(([{ body }]) => body),
        )
      : Effect.succeed(null),
  );

  return { ...version, kind };
});

const inBatches = <A, E, R>(
  rows: readonly unknown[],
  insert: (json: string) => Effect.Effect<A, E, R>,
) =>
  Effect.forEach(Array.chunksOf(rows, rowsPerInsert), (batch) => insert(JSON.stringify(batch)), {
    discard: true,
  });

const copyChanges = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`insert into library_changes(id,owner,kind,at,started_at,request,item_id,saved_by,
      reported_origin,writer_searched,written_text,written_pattern)
    select v.save_id,i.owner,'save',v.saved_at,v.started_at,v.request,i.id,v.saved_by,
      v.reported_origin,v.writer_searched,
      case when v.expected>0 then i.id::text else v.new_title end,
      case when v.expected>0
        then 'expected[-_ ]?version[^[:alnum:]]*('||v.expected||'\\M|[[:alpha:]]|$)' end
    from old_library_versions v join old_library_items i on i.id=v.item_id
    where v.number is not null order by v.saved_at,v.number`;
});

const copyTree = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const plan = yield* readPlan;
  yield* copyChanges;

  yield* inBatches(
    plan.items,
    (json) => sql`insert into library_items(id,owner,parent_id,project_id,is_folder,name,name_key,
        pinned,keep_together,page_storage,page_storage_revision,last_version,created_at,changed_at,
        archived_at,trashed_at,released,last_folder,left_out_of)
      select p.id,p.owner,p.parent,p.project,p.is_folder,p.name,p.name_key,
        case when p.id=i.id then i.pinned else false end,p.keep_together,
        case when p.id=i.id then i.page_storage else '[]' end,
        case when p.id=i.id then i.page_storage_revision else 0 end,
        case when p.id=i.id then i.last_version else coalesce(p.last_version,0) end,
        i.created_at,coalesce(c.at,i.created_at),
        case when p.id=i.id then a.archived_at end,
        case when p.id=i.id then i.trashed_at end,p.released,case when p.released then p.item end,
        case when p.left_out then p.item end
      from jsonb_to_recordset(${json}::jsonb) p(id uuid,owner text,parent uuid,project text,
          is_folder boolean,name text,name_key text,keep_together boolean,released boolean,
          left_out boolean,item uuid,changed uuid,last_version integer)
        join old_library_items i on i.id=p.item
        left join old_library_archives a on a.item_id=i.id
        left join library_changes c on c.id=p.changed`,
  );

  yield* inBatches(
    plan.folderVersions,
    (json) => sql`insert into library_versions(id,item_id,change_id,number,kind,lead,trashed_at)
      select v.save_id,v.item_id,v.save_id,v.number,v.kind,v.lead,v.trashed_at
      from jsonb_to_recordset(${json}::jsonb) p(id uuid)
        join old_library_versions v on v.save_id=p.id`,
  );

  const fileVersions = yield* Effect.forEach(plan.fileVersions, describeVersion);

  yield* inBatches(
    fileVersions,
    (json) => sql`insert into library_versions(id,item_id,change_id,number,kind,path,size,sha256,
        body,visible_text,missing,trashed_at,released)
      select p.id,p.item,p.change,p.number,coalesce(p.kind,v.kind),p.path,f.size,f.sha256,
        f.body,f.visible_text,p.missing,case when p.id=v.save_id then v.trashed_at end,p.released
      from jsonb_to_recordset(${json}::jsonb) p(id uuid,item uuid,change uuid,number integer,
          kind text,path text,save uuid,position integer,missing boolean,released boolean)
        join old_library_versions v on v.save_id=p.save
        join old_library_files f on f.save_id=p.save and f.position=p.position`,
  );

  yield* inBatches(
    plan.folderFiles,
    (json) => sql`insert into library_folder_files(version_id,position,path,file_id,file_version_id)
      select version,position,path,file,file_version from jsonb_to_recordset(${json}::jsonb)
        p(version uuid,position integer,path text,file uuid,file_version uuid)`,
  );

  yield* inBatches(
    plan.storedFiles,
    (json) => sql`insert into library_stored_files(folder,path,item_id,version_id)
      select v.folder,p.path,v.item_id,p.version
      from jsonb_to_recordset(${json}::jsonb) p(version uuid,save uuid,path text)
        join old_library_versions v on v.save_id=p.save`,
  );

  yield* inBatches(
    plan.opensTo,
    (json) => sql`update library_items i set opens_to=p.file
      from jsonb_to_recordset(${json}::jsonb) p(folder uuid,file uuid) where i.id=p.folder`,
  );
});

const copyTheRest = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`insert into library_previews(version_id,media_type,data)
    select save_id,media_type,data from old_library_previews
      join library_versions on id=save_id`;
  yield* sql`insert into library_archives(item_id,id,archived_by,reason,replaced_by,
      writer_searched,reported_origin)
    select item_id,id,archived_by,reason,replaced_by,writer_searched,reported_origin
    from old_library_archives`;
  yield* sql`insert into library_removals(item_id,folder)
    select item_id,folder from old_library_removals`;

  yield* sql`insert into library_uploads(id,owner,item_id,folder,plan,request,saved_by,
      reported_origin,token_hash,started_at,expires_at)
    select v.save_id,i.owner,i.id,v.folder,
      jsonb_build_object('_tag','Item','to',case when v.expected>0
          then jsonb_strip_nulls(jsonb_build_object('_tag','Version','item',i.id,
            'expectedVersion',v.expected,'title',v.new_title))
          else jsonb_build_object('_tag','New','title',i.title,'project',i.project_id)
            || case when i.project_id is not null and i.folder is not null
              then jsonb_build_object('folder',i.folder) else '{}' end end)
        || case when v.kind is null then '{}' else jsonb_build_object('kind',v.kind) end,
      v.request,v.saved_by,v.reported_origin,v.token_hash,v.started_at,v.expires_at
    from old_library_versions v join old_library_items i on i.id=v.item_id
    where v.number is null`;
  yield* sql`insert into library_upload_files(upload_id,position,path,size,sha256,received,
      body,visible_text)
    select f.save_id,f.position,f.path,f.size,f.sha256,f.received,f.body,f.visible_text
    from old_library_files f join library_uploads u on u.id=f.save_id`;
});

const listClientSaves = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create view client_saves as
    select owner,record_id as id,recorded_at as at,writer_searched,
      case when kind='problem' and replaces is not null and workaround is null
        then 'report[-_ ]?problem|problems[-_ ]?report' end as required_pattern,
      case when kind='problem' and replaces is not null
        then coalesce(workaround,replaces::text) else title end as text
    from project_records
    where recorded_by is not null and title is not null and kind<>'fixed' and not problem_edit
    union all
    select owner,id,started_at,writer_searched,written_pattern,written_text
    from library_changes where saved_by is not null and written_text is not null
    union all
    select i.owner,a.id,i.archived_at,a.writer_searched,'library[-_ ]?archive',i.id::text
    from library_archives a join library_items i on i.id=a.item_id
    where a.archived_by is not null`;
});

export const libraryTree = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = ["archives", "previews", "removals", "files", "versions", "items"];

  yield* sql`drop view client_saves`;

  for (const table of tables) {
    yield* sql`create temporary table ${sql(`old_library_${table}`)} on commit drop as
      select * from ${sql(`library_${table}`)}`;
  }

  yield* sql`create index on old_library_items(id)`;
  yield* sql`create index on old_library_archives(item_id)`;
  yield* sql`create index on old_library_versions(save_id)`;
  yield* sql`create index on old_library_versions(item_id)`;
  yield* sql`create index on old_library_files(save_id,position)`;

  for (const table of tables) {
    yield* sql`analyze ${sql(`old_library_${table}`)}`;
  }

  for (const table of tables) {
    yield* sql`drop table ${sql(`library_${table}`)}`;
  }

  yield* sql`drop function queue_library_removal()`;
  yield* createTables;
  yield* copyTree;
  yield* copyTheRest;
  yield* watchForRemovals;
  yield* listClientSaves;
});
