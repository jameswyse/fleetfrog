import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryArchiveReceipt,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryReplacementRefused,
  type LibraryArchiving,
} from "@fleetfrog/protocol/library/libraryItem";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { receiptSource } from "../history/receiptSources.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
import { writtenKey } from "../history/saveWriters.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { clientLabel, libraryEditor, openItems } from "./libraryAccess.ts";

import type { OwnerEvent } from "@fleetfrog/protocol/domain/hubEvent";

import type { LibraryReader } from "./libraryAccess.ts";

const decodeReceipt = Schema.decodeUnknownEffect(LibraryArchiveReceipt);

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ item: Schema.String, title: Schema.String, trashed: Schema.Boolean }),
  ),
);

const decodeArchives = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ item: Schema.String, archive: Schema.String, same: Schema.Boolean }),
  ),
);

export const isArchived = (sql: SqlClient.SqlClient) =>
  sql`exists (select 1 from library_archives where item_id=i.id)`;

const lastReplacement = (sql: SqlClient.SqlClient, reader: LibraryReader) => sql`(
  with recursive replacements as (
    select a.replaced_by as item,1 as step where a.replaced_by is not null
    union all
    select next.replaced_by,step+1 from replacements r join library_archives next on next.item_id=r.item
    where next.replaced_by is not null
  )
  select json_build_object('item',i.id,'title',i.title,'archived',${isArchived(sql)})
  from replacements r join library_items i on i.id=r.item
  where ${openItems(sql, reader)} and i.trashed_at is null order by r.step desc limit 1)`;

export const describeArchived = (sql: SqlClient.SqlClient, reader: LibraryReader) =>
  sql`(select json_build_object('at',${isoTime(sql, sql`a.archived_at`)},'reason',a.reason,
      'replacement',${lastReplacement(sql, reader)})
    from library_archives a where a.item_id=i.id)`;

export const redirectArchives = Effect.fnUntraced(function* (erasing: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with recursive erasing as (select unnest(${erasing}::uuid[]) as id),
    onward as (
      select a.item_id,a.replaced_by as item from library_archives a join erasing e on e.id=a.replaced_by
      union all
      select o.item_id,next.replaced_by from onward o join erasing e on e.id=o.item
        left join library_archives next on next.item_id=o.item
    )
    update library_archives a set replaced_by=o.item from onward o
    where o.item_id=a.item_id and (o.item is null or o.item not in (select id from erasing))`;
});

export const describeArchiver = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const { source, reported } = yield* receiptSource(caller, {
    owner: sql`i.owner`,
    key: sql`'archive:'||i.id||':'||a.id`,
    written: writtenKey(sql, sql`a.id`),
    at: sql`a.archived_at`,
  });

  const label = clientLabel(sql, caller, sql`a.archived_by`);

  return sql`(select json_build_object(
      'by',case when a.archived_by is not null then json_build_object('label',${label}) end,
      'source',${source},'reportedOrigin',${reported("a")})
    from library_archives a where a.item_id=i.id)`;
});

const lockItems = Effect.fnUntraced(function* (owner: string, items: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select id as item,title,trashed_at is not null as trashed
    from library_items where owner=${owner} and id=any(${items}::uuid[]) and last_version>0
    order by id for update`.pipe(Effect.flatMap(decodeItems));

  return found.filter(({ trashed }) => !trashed);
});

const recordChange = Effect.fnUntraced(function* (event: OwnerEvent, title: string) {
  const caller = yield* CurrentCaller;
  const audit = yield* AuditLog;

  yield* audit.recordForOwner({
    owner: caller.owner,
    by: requesterOf(caller),
    event,
    detail: { name: title },
  });
});

export const archiveItem = Effect.fn("Library.archive")(function* ({
  item,
  reason = null,
  replacement = null,
}: Pick<LibraryArchiving, "item"> & {
  readonly reason?: string | null;
  readonly replacement?: string | null;
}) {
  const caller = yield* libraryEditor;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;
  const asked = replacement === null ? [item] : [item, replacement];
  const items = yield* lockItems(caller.owner, asked);
  const found = items.find((locked) => locked.item === item);

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  const archives = yield* sql`select item_id as item,id as archive,
      archived_by is not distinct from ${grant} and reason is not distinct from ${reason}
        and replaced_by is not distinct from ${replacement}::uuid as same
    from library_archives where item_id=any(${asked}::uuid[])`.pipe(Effect.flatMap(decodeArchives));

  const existing = archives.find((archive) => archive.item === item);

  if (existing && !existing.same) {
    return yield* new LibraryItemArchived();
  }

  if (existing) {
    return yield* decodeReceipt({ ...existing, status: "ArchivedInLibrary" });
  }

  if (replacement !== null && !items.some((locked) => locked.item === replacement)) {
    return yield* new LibraryReplacementRefused({ because: "Missing" });
  }

  if (Array.isReadonlyArrayNonEmpty(archives)) {
    return yield* new LibraryReplacementRefused({ because: "Archived" });
  }

  const [archived] =
    yield* sql`insert into library_archives(item_id,archived_by,reported_origin,reason,replaced_by)
    values (${item},${grant},${reportedOrigin(caller)},${reason},${replacement}) returning id as archive`;

  yield* recordChange({ _tag: "LibraryArchived" }, found.title);

  return yield* decodeReceipt({ item, archive: archived?.archive, status: "ArchivedInLibrary" });
}, transaction);

export const unarchiveItem = Effect.fn("Library.unarchive")(function* ({
  item,
}: Pick<LibraryArchiving, "item">) {
  const { owner } = yield* libraryEditor;
  const sql = yield* SqlClient.SqlClient;
  const [found] = yield* lockItems(owner, [item]);

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  const restored = yield* sql`delete from library_archives where item_id=${item} returning 1`;

  return yield* restored.length > 0
    ? recordChange({ _tag: "LibraryUnarchived" }, found.title)
    : Effect.void;
}, transaction);
