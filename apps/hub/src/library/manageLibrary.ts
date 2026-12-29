import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryFolderNeedsProject,
  type LibraryFolderRename,
  LibraryFolderMissing,
  LibraryFolderTaken,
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

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import { transaction } from "../persistence/transaction.ts";
import { redirectArchives } from "./archivedItems.ts";
import {
  libraryEditor,
  libraryOwner,
  libraryReader,
  openItems,
  projectsReady,
  requireProject,
} from "./libraryAccess.ts";
import { findFolder, folderOf, lockFolders, resolveFolder } from "./libraryFolders.ts";

import type { OwnerEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export const keptInTrash = "30 days";

const decodeMissing = Schema.decodeUnknownEffect(MissingLibraryFiles);
const decodeTrash = Schema.decodeUnknownEffect(LibraryTrash);

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      title: Schema.String,
      project: Schema.NullOr(Schema.String),
      folder: Schema.NullOr(Schema.String),
      pinned: Schema.Boolean,
      trashed: Schema.Boolean,
    }),
  ),
);

const lockItem = Effect.fnUntraced(function* (owner: UserId, item: string) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select title,project_id as project,${folderOf(sql)} as folder,pinned,
      trashed_at is not null as trashed
    from library_items i where owner=${owner} and id=${item} and last_version>0 for update`.pipe(
    Effect.flatMap(decodeItems),
  );

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  return found;
});

export const renameFolder = Effect.fn("Library.renameFolder")(function* ({
  project,
  folder,
  name,
}: typeof LibraryFolderRename.Type) {
  yield* projectsReady(project);

  yield* transaction(
    Effect.gen(function* () {
      const caller = yield* libraryEditor;
      const { owner } = caller;
      yield* requireProject(owner, project);
      yield* lockFolders(owner);

      if ((yield* findFolder(owner, project, folder)) !== folder) {
        return yield* new LibraryFolderMissing();
      }

      if (name === folder) {
        return undefined;
      }

      const existing = yield* findFolder(owner, project, name);

      if (existing !== null && existing !== folder) {
        return yield* new LibraryFolderTaken();
      }

      const sql = yield* SqlClient.SqlClient;

      const changed = yield* sql`update library_items set folder=${name}
        where owner=${owner} and project_id=${project} and folder=${folder}
        returning title, last_version>0 as saved`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Array(
              Schema.Struct({
                title: Schema.String,
                saved: Schema.Boolean,
              }),
            ),
          ),
        ),
      );

      const audit = yield* AuditLog;

      for (const item of changed) {
        if (item.saved) {
          yield* audit.recordForOwner({
            owner,
            by: requesterOf(caller),
            event: { _tag: "LibraryItemChanged" },
            detail: { name: item.title, folder: name },
          });
        }
      }

      return undefined;
    }),
  );
});

export const editItem = Effect.fn("Library.edit")(function* ({
  item,
  title,
  project,
  folder,
  pinned,
}: typeof LibraryEdit.Type) {
  yield* projectsReady(project);

  yield* transaction(
    Effect.gen(function* () {
      const caller = yield* libraryEditor;
      const { owner } = caller;
      const sql = yield* SqlClient.SqlClient;
      yield* requireProject(owner, project);
      yield* lockFolders(owner);
      const before = yield* lockItem(owner, item);

      if (before.trashed) {
        return yield* new LibraryItemMissing();
      }

      const destination = project === undefined ? before.project : project;
      const moved = destination !== before.project;

      if (folder !== undefined && folder !== null && destination === null) {
        return yield* new LibraryFolderNeedsProject();
      }

      const after = {
        title: title ?? before.title,
        project: destination,
        folder: yield* folder === undefined
          ? findFolder(owner, destination, before.folder)
          : resolveFolder(owner, destination, folder),
        pinned: pinned ?? before.pinned,
      };

      const renamed = after.title !== before.title;
      const filed = after.folder !== before.folder;
      const pinChanged = after.pinned !== before.pinned;

      if (!renamed && !moved && !filed && !pinChanged) {
        return undefined;
      }

      yield* sql`update library_items set title=${after.title},project_id=${after.project},
        folder=${after.folder},pinned=${after.pinned} where id=${item}`;

      return yield* AuditLog.use((audit) =>
        audit.recordForOwner({
          owner,
          by: requesterOf(caller),
          event: { _tag: "LibraryItemChanged" },
          detail: {
            name: after.title,
            ...(renamed && { previousName: before.title }),
            ...(moved && { projectsChanged: true }),
            ...(filed && { folder: after.folder }),
            ...(pinChanged && { pinned: after.pinned }),
          },
        }),
      );
    }),
  );
});

const recordChange = Effect.fnUntraced(function* (
  { title }: { readonly title: string },
  version: number | null,
  event: OwnerEvent,
) {
  const caller = yield* CurrentCaller;
  const audit = yield* AuditLog;
  yield* audit.recordForOwner({
    owner: caller.owner,
    by: requesterOf(caller),
    event,
    detail: { name: title, ...(version !== null && { version }) },
  });
});

const lockVersion = Effect.fnUntraced(function* (item: string, version: number) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select trashed_at is not null as trashed from library_versions
    where item_id=${item} and number=${version} for update`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ trashed: Schema.Boolean }))),
    ),
  );

  if (!found) {
    return yield* new LibraryVersionMissing();
  }

  return found;
});

const targetInTrash = Effect.fnUntraced(function* (
  parent: { readonly trashed: boolean },
  item: string,
  version: number | null,
) {
  if (version === null) {
    return parent.trashed;
  }

  if (parent.trashed) {
    return yield* new LibraryItemMissing();
  }

  return (yield* lockVersion(item, version)).trashed;
});

export const trash = Effect.fn("Library.trash")(function* ({ item, version }: LibraryTarget) {
  const { owner } = yield* libraryEditor;
  const sql = yield* SqlClient.SqlClient;
  const found = yield* lockItem(owner, item);
  const trashed = yield* targetInTrash(found, item, version);

  if (trashed) {
    return undefined;
  }

  if (version === null) {
    yield* sql`update library_items set trashed_at=clock_timestamp() where id=${item}`;
  } else {
    yield* sql`update library_versions set trashed_at=clock_timestamp()
      where item_id=${item} and number=${version}`;

    const [left] = yield* sql`select 1 from library_versions
      where item_id=${item} and number is not null and trashed_at is null limit 1`;

    if (!left) {
      return yield* new LibraryOnlyVersion();
    }
  }

  return yield* recordChange(found, version, { _tag: "LibraryTrashed" });
}, transaction);

export const restore = Effect.fn("Library.restore")(function* ({ item, version }: LibraryTarget) {
  const { owner } = yield* libraryEditor;
  const sql = yield* SqlClient.SqlClient;
  const found = yield* lockItem(owner, item);
  const trashed = yield* targetInTrash(found, item, version);

  if (!trashed) {
    return;
  }

  yield* version === null
    ? sql`update library_items set trashed_at=null where id=${item}`
    : sql`update library_versions set trashed_at=null where item_id=${item} and number=${version}`;

  yield* recordChange(found, version, { _tag: "LibraryRestored" });
}, transaction);

export const erase = Effect.fn("Library.erase")(function* ({ item, version }: LibraryTarget) {
  const owner = yield* libraryOwner;
  const sql = yield* SqlClient.SqlClient;
  const found = yield* lockItem(owner, item);

  if (version === null) {
    if (!found.trashed) {
      return yield* new LibraryItemMissing();
    }

    yield* redirectArchives([item]);
    yield* sql`delete from library_items where id=${item}`;
  } else {
    if (!(yield* lockVersion(item, version)).trashed) {
      return yield* new LibraryVersionMissing();
    }

    yield* sql`delete from library_versions where item_id=${item} and number=${version}`;
  }

  return yield* recordChange(found, version, { _tag: "LibraryErased" });
}, transaction);

export const readTrash = Effect.fn("Library.readTrash")(function* () {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const visible = openItems(sql, reader);

  return yield* sql`with trashed as (
      select i.id as item,null::integer as version,i.trashed_at,
        (select number from library_versions where item_id=i.id and number is not null
          order by trashed_at is null desc,number desc limit 1) as shown
      from library_items i where ${visible} and i.trashed_at is not null
      union all
      select i.id,v.number,v.trashed_at,v.number
      from library_items i join library_versions v on v.item_id=i.id
      where ${visible} and i.trashed_at is null and v.trashed_at is not null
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
  const sql = yield* SqlClient.SqlClient;
  yield* lockItem(owner, item);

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

export const readMissingFiles = Effect.fn("Library.readMissingFiles")(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select i.id as item,i.title,v.number as version,
      json_agg(f.path order by f.position) as paths
    from library_files f join library_versions v using(save_id)
      join library_items i on i.id=v.item_id
    where i.owner=${owner} and f.missing and v.number is not null
      and i.trashed_at is null and v.trashed_at is null
    group by i.id,v.number order by i.title,i.id,v.number desc`.pipe(Effect.flatMap(decodeMissing));
}, transaction);
