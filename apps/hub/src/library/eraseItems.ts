import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";
import {
  LibraryItemMissing,
  LibraryVersionMissing,
  type LibraryTarget,
} from "@fleetfrog/protocol/library/libraryItem";

import { AuditLog } from "../activity/auditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { transaction } from "../persistence/transaction.ts";
import { dropUnusedPictures } from "./itemIcons.ts";
import { libraryOwner } from "./libraryAccess.ts";
import { labelOf, lockLibrary, openTree } from "./libraryTree.ts";
import { itemsToErase, keptInTrash, listedElsewhere, versionListed } from "./readTrash.ts";
import { readVersions } from "./treeEdits.ts";

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));
const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const decodeExpired = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      version: Schema.NullOr(Schema.Int),
    }),
  ),
);

const redirectArchives = Effect.fnUntraced(function* (erasing: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with recursive erasing as (select unnest(${erasing}::uuid[]) as id),
    onward as (
      select a.item_id,a.replaced_by as item from library_archives a join erasing e on e.id=a.replaced_by
      union all
      select o.item_id,next.replaced_by from onward o join erasing e on e.id=o.item
        left join library_archives next on next.item_id=o.item
    ) cycle item set looped using seen
    update library_archives a set replaced_by=nullif(o.item,a.item_id) from onward o
    where o.item_id=a.item_id and (o.item is null or o.item not in (select id from erasing))`;
});

const dropUnlisted = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`delete from library_versions v using library_items i
    where i.id=v.item_id and i.owner=${owner} and (i.released or v.released)
      and not ${versionListed(sql, sql`v.id`)}`;
  yield* sql`delete from library_items i where i.owner=${owner} and i.released
    and not exists (select 1 from library_versions where item_id=i.id)`;
});

const folderBefore = (sql: SqlClient.SqlClient) =>
  sql`coalesce((
      with recursive above as (
        select id,parent_id,keep_together from library_items where id=i.parent_id
        union all
        select f.id,f.parent_id,f.keep_together from library_items f join above a on f.id=a.parent_id
      )
      select id from above where keep_together limit 1),i.parent_id,i.last_folder)`;

const folderOutside = (sql: SqlClient.SqlClient, erasing: readonly string[]) =>
  sql`(
      with recursive above as (
        select id,parent_id,1 as step from library_items where id=i.parent_id
        union all
        select f.id,f.parent_id,step+1 from library_items f join above a on f.id=a.parent_id
      )
      select id from above where not id=any(${erasing}::uuid[]) order by step limit 1)`;

const eraseItems = Effect.fnUntraced(function* (
  owner: UserId,
  chosen: readonly string[],
  { keepListed }: { readonly keepListed: boolean },
) {
  const sql = yield* SqlClient.SqlClient;

  const roots = sql`select id from library_items where owner=${owner} and id=any(${chosen}::uuid[])`;

  const found = yield* sql`with recursive ${itemsToErase(sql, roots)}
    select id from doomed`.pipe(Effect.flatMap(decodeIds));

  const doomed = found.map(({ id }) => id);

  if (keepListed) {
    yield* sql`update library_items i
      set last_folder=${folderBefore(sql)},parent_id=null,released=true,trashed_at=null,archived_at=null
      where i.id=any(${doomed}::uuid[]) and not i.is_folder and ${listedElsewhere(sql, sql`i.id`, sql`select unnest(${doomed}::uuid[])`)}`;
  }

  yield* sql`update library_items i set last_folder=${folderBefore(sql)},
      parent_id=case when i.is_folder or i.archived_at is not null
        then ${folderOutside(sql, doomed)} end
    where parent_id=any(${doomed}::uuid[]) and not id=any(${doomed}::uuid[])`;

  yield* redirectArchives(doomed);
  yield* sql`delete from library_archives a using library_items i
    where i.id=a.item_id and i.id=any(${doomed}::uuid[])`;
  yield* sql`delete from library_items where id=any(${doomed}::uuid[]) and not released`;
  yield* dropUnlisted(owner);
});

const eraseVersion = Effect.fnUntraced(function* (owner: UserId, version: string) {
  const sql = yield* SqlClient.SqlClient;

  const onlyForFolder = sql`exists (
      select 1 from library_changes c where c.id=v.change_id
        and (c.item_id=erased.item_id or exists (
          select 1 from library_change_steps s where s.change_id=c.id and s.item_id=v.item_id
            and s.after->>'copiedFor'=erased.item_id::text))
        and not exists (
          select 1 from library_change_steps s join library_changes later on later.id=s.change_id
          where s.item_id=erased.item_id and s.after @> '{"keepTogether":true}' and later.sequence>c.sequence))
    and not ${versionListed(sql, sql`v.id`, sql`erased.id`)}`;

  yield* sql`update library_items i set last_folder=${folderBefore(sql)},parent_id=null,
      released=true,trashed_at=null,left_out_of=null
    from library_versions erased
    where erased.id=${version} and i.left_out_of=erased.item_id
      and i.trashed_at<=erased.trashed_at
      and not exists (select 1 from library_comments where item_id=i.id)
      and not exists (select 1 from library_versions v where v.item_id=i.id
        and (not (${onlyForFolder}) or not exists (select 1 from library_folder_files
            where file_version_id=v.id and version_id=erased.id)))`;
  yield* sql`with recursive erased as (
      delete from library_versions where id=${version} returning id,item_id,trashed_at
    ), inside as (
      select item_id as id from erased
      union
      select i.id from library_items i join inside f on i.parent_id=f.id where i.trashed_at is null
    ), files as (
      select id from inside
      union
      select i.id from library_items i join erased on i.left_out_of=erased.item_id
        and i.trashed_at<=erased.trashed_at
    )
    delete from library_versions v using library_folder_files l,erased
    where l.version_id=erased.id and v.id=l.file_version_id and ${onlyForFolder}
      and v.trashed_at is null and v.item_id in (select id from files)
      and not exists (select 1 from library_comments where item_id=v.item_id and version=v.number)
      and exists (select 1 from library_versions newer where newer.item_id=v.item_id
        and newer.number>v.number and newer.trashed_at is null and not newer.released)`;
  yield* dropUnlisted(owner);
});

export const eraseFromLibrary = Effect.fn("Library.erase")(function* ({
  item: id,
  version,
}: LibraryTarget) {
  const owner = yield* libraryOwner;
  const tree = yield* openTree(owner);
  const item = yield* tree.find(id);

  if (!item || item.released) {
    return yield* new LibraryItemMissing();
  }

  if (version === null) {
    if (!item.trashed) {
      return yield* new LibraryItemMissing();
    }

    yield* eraseItems(owner, [id], { keepListed: false });
  } else {
    const found = (yield* readVersions(tree, id)).find(({ number }) => number === version);

    if (!found?.trashed) {
      return yield* new LibraryVersionMissing();
    }

    yield* eraseVersion(owner, found.id);
  }

  yield* dropUnusedPictures(owner);
  const audit = yield* AuditLog;
  const sql = yield* SqlClient.SqlClient;
  yield* audit.recordForOwner({
    owner,
    by: { grant: null },
    event: { _tag: "LibraryErased" },
    detail: { name: labelOf(item), ...(version !== null && { version }) },
  });
  yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["saves"])));

  return undefined;
}, transaction);

const eraseExpiredOf = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockLibrary(owner);

  const expired = (table: string) =>
    sql`${sql(table)}.trashed_at<clock_timestamp()-${keptInTrash}::interval`;

  const items = yield* sql`select id,coalesce(name,'') as name,null::integer as version
    from library_items i where owner=${owner} and ${expired("i")}`.pipe(
    Effect.flatMap(decodeExpired),
  );

  yield* eraseItems(
    owner,
    items.map(({ id }) => id),
    { keepListed: true },
  );

  const versions = yield* sql`select v.id,coalesce(i.name,'') as name,v.number as version
    from library_versions v join library_items i on i.id=v.item_id
    where i.owner=${owner} and ${expired("v")}`.pipe(Effect.flatMap(decodeExpired));

  yield* sql`update library_versions v set released=true,trashed_at=null
    where id=any(${versions.map(({ id }) => id)}::uuid[])
      and ${versionListed(sql, sql`v.id`)}`;

  for (const { id } of versions) {
    yield* sql`select 1 from library_versions where id=${id} and not released`.pipe(
      Effect.flatMap((left) => (left.length > 0 ? eraseVersion(owner, id) : Effect.void)),
    );
  }

  yield* dropUnusedPictures(owner);

  const audit = yield* AuditLog;

  for (const { name, version } of [...items, ...versions]) {
    yield* audit.recordForOwner({
      owner,
      by: null,
      event: { _tag: "LibraryExpired" },
      detail: { name, ...(version !== null && { version }) },
    });
  }

  yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["saves"])));
});

export const eraseExpired = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`delete from library_uploads where expires_at<clock_timestamp()`;

  const owners = yield* sql`select owner from library_items
      where trashed_at<clock_timestamp()-${keptInTrash}::interval
    union
    select i.owner from library_versions v join library_items i on i.id=v.item_id
      where v.trashed_at<clock_timestamp()-${keptInTrash}::interval`.pipe(
    Effect.flatMap(decodeOwners),
  );

  yield* Effect.forEach(owners, ({ owner }) => sql.withTransaction(eraseExpiredOf(owner)), {
    discard: true,
  });
});
