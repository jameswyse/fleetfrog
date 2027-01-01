import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { entriesPerPage, LibraryEntry } from "@fleetfrog/protocol/library/libraryEntries";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryArchived, LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { versionSource } from "./libraryAuthors.ts";
import {
  describeArchived,
  filesIn,
  hasPreview,
  hasVersions,
  marks,
  openLibrary,
  totalsOf,
} from "./openLibrary.ts";

import type { Statement } from "effect/sql";

import type {
  EntryCursor,
  EntrySort,
  LibraryPlace,
} from "@fleetfrog/protocol/library/libraryEntries";

import type { LibraryReader } from "./libraryAccess.ts";

type Sql = SqlClient.SqlClient;

const excerptLength = 600;

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      entry: Schema.Record(Schema.String, Schema.Unknown),
      archived: Schema.NullOr(LibraryArchived),
      opens: Schema.NullOr(LibraryEntry.fields.opens.schema),
      contents: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
      lead: Schema.NullOr(Schema.Struct({ path: Schema.String, size: Schema.Finite })),
    }),
  ),
);

const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(LibraryEntry));

const decodeFolders = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      archived: Schema.Boolean,
      trashed: Schema.Boolean,
      kept: Schema.Boolean,
    }),
  ),
);

export const countFiles = (sql: Sql, wanted: Statement.Fragment) => sql`(
    select top.id,(sum(n.files) filter (where top.in_archive or not a.in_archive))::integer as files,
      (sum(n.files) filter (where not top.in_archive and a.in_archive))::integer as archived,
      max(n.changed_at) filter (where top.in_archive or not a.in_archive) as changed_at
    from folders f cross join unnest(f.inside) above(id) join folders top on top.id=above.id
      cross join lateral (
        select ${marks.archive(sql)} as archived,${marks.trash(sql)} as trashed,count(*) as files,
          max(i.changed_at) as changed_at
        from library_items i where i.parent_id=f.id and not i.is_folder group by 1,2
      ) n cross join lateral (select f.in_archive or n.archived as in_archive) a
    where f.inside&&array(${wanted}) and top.id in (${wanted})
      and (top.in_trash or not (f.in_trash or n.trashed))
    group by top.id
  )`;

export const opensTo = (sql: Sql) => sql`(
    select o.id from items o join folders f on f.id=o.parent_id
    where o.id=i.opens_to and i.id=any(f.inside)
      and (i.in_archive or not o.in_archive) and (i.in_trash or not o.in_trash)
  )`;

const folderOpeningTo = (sql: Sql) => sql`(
    select json_build_object('id',g.id,'name',g.names[cardinality(g.names)])
    from library_items o join folders g on g.id=o.id
      join folders p on p.id=i.parent_id and o.id=any(p.inside)
    where o.opens_to=i.id order by cardinality(g.inside) desc limit 1
  )`;

export const describeContents = (
  sql: Sql,
  { author }: Pick<Effect.Success<ReturnType<typeof versionSource>>, "author">,
) => sql`'version',v.number,'kind',v.kind,'size',t.size,'files',t.files,'missing',t.missing,
    'saved',json_build_object('change',c.id,'at',${isoTime(sql, sql`c.at`)},'note',c.note,
      'by',${author})`;

export const describeEntries = Effect.fnUntraced(function* (
  reader: LibraryReader,
  ids: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;
  const { author } = yield* versionSource();

  const rows = yield* sql`with ${openLibrary(sql, reader)},
    wanted as (select id,place from unnest(${ids}::uuid[]) with ordinality as w(id,place))
    select json_build_object('id',i.id,'name',i.title,'description',i.description,
        'icon',i.icon,'parent',i.parent_id,'project',i.project,'path',i.names,'pinned',i.pinned,
        'createdAt',${isoTime(sql, sql`i.created_at`)},
        'changedAt',${isoTime(sql, sql`i.changed_at`)},
        'opened',case when i.opened_at is not null then json_build_object(
          'at',${isoTime(sql, sql`i.opened_at`)},'in',i.opened_in) end,
        'folder',case when i.is_folder then json_build_object('keepTogether',i.keep_together,
          'opensTo',${opensTo(sql)},'files',coalesce(n.files,0),
          'archived',coalesce(n.archived,0)) end) as entry,
      ${describeArchived(sql)} as archived,
      case when not i.is_folder then ${folderOpeningTo(sql)} end as opens,
      case when v.id is not null then json_build_object(${describeContents(sql, { author })},
        'excerpt',left(l.body,${excerptLength}),
        'preview',${hasPreview(sql, reader, sql`v.id`)}) end as contents,
      case when l.path is not null then json_build_object('path',l.path,'size',l.size) end as lead
    from wanted w join items i on i.id=w.id
      left join ${countFiles(sql, sql`select id from wanted`)} n on n.id=i.id
      left join lateral (
        select * from library_versions where item_id=i.id and trashed_at is null and not released
          and ${hasVersions(sql)} order by number desc limit 1
      ) v on true
      left join library_changes c on c.id=v.change_id ${totalsOf(sql, reader, sql`v.id`)}
      left join lateral (select * from ${filesIn(sql, reader, sql`v.id`)} f
        order by f.position<>coalesce(v.lead,0),f.position limit 1) l on true
    order by w.place`.pipe(Effect.flatMap(decodeRows));

  return yield* decodeEntries(
    rows.map(({ entry: { icon, ...entry }, archived, opens, contents, lead }) => ({
      ...entry,
      ...(icon !== null && { icon }),
      ...(archived && { archived }),
      ...(opens && { opens }),
      contents: contents && {
        ...contents,
        lead: lead && { ...lead, mediaType: mediaTypeOf(lead.path) },
      },
    })),
  );
});

export const findFolder = Effect.fnUntraced(function* (reader: LibraryReader, place: LibraryPlace) {
  const sql = yield* SqlClient.SqlClient;

  const chosen =
    "folder" in place
      ? sql`f.id=${place.folder}`
      : sql`f.project=${place.project} and cardinality(f.inside)=1`;

  const [found] = yield* sql`with ${openLibrary(sql, reader)}
    select f.id,f.in_archive as archived,f.in_trash as trashed,f.in_kept as kept from folders f
    where ${chosen} ${reader.trash ? sql`` : sql`and not f.in_trash`}`.pipe(
    Effect.flatMap(decodeFolders),
  );

  return found ?? ("folder" in place ? yield* new LibraryItemMissing() : null);
});

const decodeFound = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      rank: Schema.Int,
      candidates: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      key: Schema.Union([Schema.String, Schema.Finite]),
    }),
  ),
);
export type FoundEntry = Effect.Success<ReturnType<typeof decodeFound>>[number];

export interface PageAsked {
  readonly after?: EntryCursor | undefined;
  readonly limit?: number | undefined;
}

export const sortKey = (
  sql: Sql,
  reader: LibraryReader,
  by: EntrySort["by"],
  changedAt = sql`i.changed_at`,
) =>
  ({
    name: sql`lower(i.title)`,
    changed: sql`(extract(epoch from ${changedAt})*1000)::float8`,
    size: sql`coalesce((select t.size from (select id from library_versions
        where item_id=i.id and trashed_at is null and not released and ${hasVersions(sql)}
        order by number desc limit 1) v ${totalsOf(sql, reader, sql`v.id`)}),0)`,
  })[by];

export const readPage = Effect.fnUntraced(function* (
  tables: Statement.Fragment,
  found: Statement.Fragment,
  { after, limit = entriesPerPage }: PageAsked,
  { by, descending }: EntrySort,
) {
  const sql = yield* SqlClient.SqlClient;
  const direction = descending ? sql`desc` : sql`asc`;
  const beyond = descending ? sql`<` : sql`>`;
  const type = by === "name" ? sql`text` : sql`float8`;

  const rows = yield* sql`with ${tables}, found as materialized (${found})
    select * from found
    ${
      after
        ? sql`where rank>${after.rank} or (rank=${after.rank}
            and (key,id)${beyond}(${after.key}::${type},${after.id}::uuid))`
        : sql``
    }
    order by rank,key ${direction},id ${direction} limit ${limit + 1}`.pipe(
    Effect.flatMap(decodeFound),
  );

  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;

  return { page, next: last ? { id: last.id, key: last.key, rank: last.rank } : null };
});
