import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  LibraryItemMissing,
  LibraryOnlyVersion,
  LibraryPreviewRefused,
  LibraryTrash,
  LibraryVersionMissing,
  maximumPreviewBytes,
  MissingLibraryFiles,
  type LibraryEdit,
  type LibraryPreview,
  type LibraryTarget,
} from "@fleetfrog/protocol/library/libraryItem";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import {
  libraryEditor,
  libraryOwner,
  projectsReady,
  requireProject,
  transaction,
} from "./libraryAccess.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const keptInTrash = "30 days";

const decodeMissing = Schema.decodeUnknownEffect(MissingLibraryFiles);
const decodeTrash = Schema.decodeUnknownEffect(LibraryTrash);

export const editItem = Effect.fn("Library.edit")(function* ({
  item,
  title,
  project,
}: typeof LibraryEdit.Type) {
  yield* projectsReady(project);

  yield* transaction(
    Effect.gen(function* () {
      const { owner } = yield* libraryEditor;
      const sql = yield* SqlClient.SqlClient;
      yield* requireProject(owner, project);

      const [edited] = yield* sql`update library_items set title=coalesce(${title ?? null},title),
        project_id=${project === undefined ? sql`project_id` : sql`${project}`}
        where owner=${owner} and id=${item} and last_version>0 and trashed_at is null returning id`;

      if (!edited) {
        return yield* new LibraryItemMissing();
      }

      return undefined;
    }),
  );
});

const lockItem = Effect.fnUntraced(function* (owner: UserId, item: string) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select 1 from library_items
    where owner=${owner} and id=${item} and last_version>0 for update`;

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  return sql;
});

const requireVersion = (rows: readonly unknown[]) =>
  rows.length > 0 ? Effect.void : Effect.fail(new LibraryVersionMissing());

export const trash = Effect.fn("Library.trash")(function* ({ item, version }: LibraryTarget) {
  const sql = yield* lockItem(yield* libraryOwner, item);

  if (version === null) {
    yield* sql`update library_items set trashed_at=coalesce(trashed_at,clock_timestamp())
      where id=${item}`;

    return undefined;
  }

  yield* requireVersion(
    yield* sql`update library_versions set trashed_at=coalesce(trashed_at,clock_timestamp())
      where item_id=${item} and number=${version} returning 1`,
  );

  const [left] = yield* sql`select 1 from library_versions
    where item_id=${item} and number is not null and trashed_at is null limit 1`;

  return yield* left ? Effect.void : Effect.fail(new LibraryOnlyVersion());
}, transaction);

export const restore = Effect.fn("Library.restore")(function* ({ item, version }: LibraryTarget) {
  const sql = yield* lockItem(yield* libraryOwner, item);

  if (version === null) {
    yield* sql`update library_items set trashed_at=null where id=${item}`;

    return;
  }

  yield* requireVersion(
    yield* sql`update library_versions set trashed_at=null
      where item_id=${item} and number=${version} returning 1`,
  );
}, transaction);

export const erase = Effect.fn("Library.erase")(function* ({ item, version }: LibraryTarget) {
  const sql = yield* lockItem(yield* libraryOwner, item);

  if (version !== null) {
    return yield* requireVersion(
      yield* sql`delete from library_versions
        where item_id=${item} and number=${version} and trashed_at is not null returning 1`,
    );
  }

  const [erased] =
    yield* sql`delete from library_items where id=${item} and trashed_at is not null returning 1`;

  return yield* erased ? Effect.void : Effect.fail(new LibraryItemMissing());
}, transaction);

export const readTrash = Effect.fn("Library.readTrash")(function* () {
  const { owner } = yield* requireOwner;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with trashed as (
      select i.id as item,null::integer as version,i.trashed_at,
        (select number from library_versions where item_id=i.id and number is not null
          order by trashed_at is null desc,number desc limit 1) as shown
      from library_items i where i.owner=${owner} and i.last_version>0 and i.trashed_at is not null
      union all
      select i.id,v.number,v.trashed_at,v.number
      from library_items i join library_versions v on v.item_id=i.id
      where i.owner=${owner} and i.trashed_at is null and v.trashed_at is not null
    )
    select t.item,t.version,i.title,v.kind,i.project_id as project,s.size,s.versions,
      ${isoTime(sql, sql`t.trashed_at`)} as "trashedAt",
      ${isoTime(sql, sql`(t.trashed_at+${keptInTrash}::interval)`)} as "erasedAfter"
    from trashed t join library_items i on i.id=t.item
    join library_versions v on v.item_id=t.item and v.number=t.shown
    cross join lateral (
      select sum(f.size)::float8 as size,count(distinct f.save_id)::integer as versions
      from library_versions o join library_files f using(save_id)
      where o.item_id=t.item and o.number is not null and (t.version is null or o.number=t.version)
    ) s order by t.trashed_at desc,t.item,t.version`.pipe(Effect.flatMap(decodeTrash));
}, transaction);

export const savePreview = Effect.fn("Library.savePreview")(function* ({
  item,
  version,
  image,
}: typeof LibraryPreview.Type) {
  const owner = yield* libraryOwner;
  const sql = yield* lockItem(owner, item);

  const [found] = yield* sql`select v.save_id as save from library_versions v
    where item_id=${item} and number=${version} and trashed_at is null`;

  if (!found) {
    return yield* new LibraryVersionMissing();
  }

  if (image.data.byteLength > maximumPreviewBytes || !isSupportedImage(image)) {
    return yield* new LibraryPreviewRefused();
  }

  const [saved] = yield* sql`insert into library_previews(save_id,media_type,data)
    values (${found.save},${image.mediaType},${image.data}) on conflict do nothing returning 1`;

  return yield* saved ? Effect.void : Effect.fail(new LibraryPreviewRefused());
}, transaction);

export const readMissingFiles = Effect.fn("Library.readMissingFiles")(function* () {
  const { owner } = yield* requireOwner;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select i.id as item,i.title,v.number as version,
      json_agg(f.path order by f.position) as paths
    from library_files f join library_versions v using(save_id)
      join library_items i on i.id=v.item_id
    where i.owner=${owner} and f.missing and v.number is not null
      and i.trashed_at is null and v.trashed_at is null
    group by i.id,v.number order by i.title,i.id,v.number desc`.pipe(Effect.flatMap(decodeMissing));
}, transaction);
