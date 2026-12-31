import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryTrash } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { libraryReader } from "./libraryAccess.ts";
import { filesIn, hasVersions, openLibrary } from "./openLibrary.ts";

export const keptInTrash = "30 days";

const decodeTrash = Schema.decodeUnknownEffect(LibraryTrash);

export const readTrash = Effect.fn("Library.readTrash")(function* () {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${openLibrary(sql, reader)}, trashed as materialized (
      select i.id as item,null::integer as version,i.trashed_at,i.title,i.names,i.project,i.is_folder,
        i.keep_together,(select id from library_versions where item_id=i.id and not released
          order by trashed_at is null desc,number desc limit 1) as shown
      from items i where i.trashed_at is not null
      union all
      select i.id,v.number,v.trashed_at,i.title,i.names,i.project,i.is_folder,i.keep_together,v.id
      from items i join library_versions v on v.item_id=i.id
      where not i.in_trash and ${hasVersions(sql)} and v.trashed_at is not null
        and not v.released
    )
    select t.item,t.version,t.title,t.names as path,coalesce(v.kind,'file') as kind,t.project,s.size,s.versions,
      ${isoTime(sql, sql`t.trashed_at`)} as "trashedAt",
      ${isoTime(sql, sql`(t.trashed_at+${keptInTrash}::interval)`)} as "erasedAfter",
      case when t.is_folder then json_build_object('keepTogether',t.keep_together,'files',s.files)
        end as folder
    from trashed t left join library_versions v on v.id=t.shown
    cross join lateral (
      with recursive under as (
        select t.item as id where t.version is null
        union all
        select i.id from under u join library_items i on i.parent_id=u.id
        where i.trashed_at is null and not i.released
      )
      select coalesce(sum(f.size),0)::float8 as size,
        greatest(count(*) filter (where f.item_id=t.item),(select count(*) from library_versions
          where item_id=t.item and not released and (t.version is null or number=t.version)))::integer
          as versions,
        case when t.version is null then count(distinct f.item_id)
          else count(*) end::integer as files
      from (
        select v.item_id,v.size from under u join library_versions v on v.item_id=u.id
        where v.path is not null and not v.released
        union all
        select f.file,f.size from ${filesIn(sql, reader, sql`v.id`)} f where t.version is not null
      ) f
    ) s order by t.trashed_at desc,t.item,t.version`.pipe(Effect.flatMap(decodeTrash));
}, transaction);
