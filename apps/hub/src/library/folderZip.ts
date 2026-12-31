import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isoTime } from "../history/sessionHeader.ts";
import { filesIn, latestVersion, openLibrary } from "./openLibrary.ts";
import { copiesOf, VersionFile } from "./versionFiles.ts";
import { zipRootName } from "./zipNames.ts";

import type { LibraryReader } from "./libraryAccess.ts";

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...VersionFile.fields,
      title: Schema.String,
      segments: Schema.Array(Schema.String),
      savedAt: Schema.DateFromString,
      missing: Schema.Boolean,
    }),
  ),
);

export const findFolderFiles = Effect.fnUntraced(function* (reader: LibraryReader, folder: string) {
  const sql = yield* SqlClient.SqlClient;

  const files = yield* sql`with ${openLibrary(sql, reader)}, chosen as (
      select * from folders where id=${folder} and not in_trash and not in_archive
    ), versions as (
      select top.names[cardinality(top.names)] as title,
        case when i.id=top.id then '{}' else parent.names[cardinality(top.names)+1:] || i.name end
          as segments,
        i.is_folder,v.id,${isoTime(sql, sql`c.at`)} as "savedAt"
      from chosen top join items i on not i.in_archive and not i.in_trash
      left join folders parent on parent.id=i.parent_id
      ${latestVersion(sql)}
      where (i.id=top.id or top.id=any(parent.inside))
        and (not i.is_folder or i.keep_together)
        and (i.kept_in is null or i.kept_in=any(top.inside[1:cardinality(top.inside)-1]))
    )
    select v.title,v."savedAt",f.path,f.size,f.sha256,f.missing,${copiesOf(sql)} as copies,relative.segments
    from versions v cross join lateral ${filesIn(sql, { projects: "all" }, sql`v.id`)} f
    join items member on member.id=f.file and not member.in_archive and not member.in_trash
    left join library_versions content on content.id=f.id and content.item_id=f.file
    cross join lateral (select case when v.is_folder then v.segments || string_to_array(f.path,'/')
      else v.segments end as segments) relative
    where f.id is null or (content.trashed_at is null and not content.released)
    order by array_to_string(relative.segments,'/') collate "C",f.position`.pipe(
    Effect.flatMap(decodeFiles),
  );

  const [first] = files;

  return first ? { folder: zipRootName(first.title), files } : null;
});
