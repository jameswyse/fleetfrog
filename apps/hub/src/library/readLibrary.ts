import { Array, Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  itemsPerPage,
  LibraryArchived,
  LibraryCounts,
  LibraryItem,
  LibraryItemMissing,
  LibraryNeighbours,
  LibraryPage,
  LibraryVersionMissing,
} from "@fleetfrog/protocol/library/libraryItem";
import { searchWords, shortestTextSearch } from "@fleetfrog/protocol/library/searchWords";

import { receiptSource } from "../history/receiptSources.ts";
import { writtenKey } from "../history/saveWriters.ts";
import {
  hasPhrase,
  matchedText,
  phrasePattern,
  runSearch,
  withoutWorkers,
} from "../history/searchText.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { snapshot } from "../persistence/transaction.ts";
import { clientLabel, libraryReader } from "./libraryAccess.ts";
import { FoundFile, matchingLine } from "./matchingLine.ts";
import {
  describeArchived,
  filesIn,
  folderInProject,
  hasPreview,
  hasVersions,
  isWhole,
  latestVersion,
  openLibrary,
  totalsOf,
} from "./openLibrary.ts";

import type { Statement } from "effect/sql";

import type {
  LibraryFilter,
  LibraryRead,
  LibrarySections,
} from "@fleetfrog/protocol/library/libraryItem";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { LibraryReader } from "./libraryAccess.ts";

const excerptLength = 600;

const decodeCounts = Schema.decodeUnknownEffect(LibraryCounts);
const decodeNeighbours = Schema.decodeUnknownEffect(Schema.Tuple([LibraryNeighbours]));
const decodePage = Schema.decodeUnknownEffect(LibraryPage);
const decodeItem = Schema.decodeUnknownEffect(LibraryItem);

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ items: Schema.Int })]),
);

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      key: Schema.Union([Schema.String, Schema.Finite]),
      section: Schema.String,
      item: Schema.String,
      lead: Schema.Struct({ path: Schema.String, size: Schema.Finite }),
      excerpt: Schema.NullOr(Schema.String),
      listing: Schema.Record(Schema.String, Schema.Unknown),
      archived: Schema.NullOr(LibraryArchived),
      match: Schema.NullOr(FoundFile),
    }),
  ),
);

export const versionReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`c.owner`,
  key: sql`'library:'||c.item_id||':'||c.id`,
  written: writtenKey(sql, sql`c.id`),
  at: sql`c.started_at`,
});

export const versionSource = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const { source, reported } = yield* receiptSource(caller, versionReceipt(sql));
  const origin = reported("c");
  const label = clientLabel(sql, caller, sql`c.saved_by`);

  return {
    source,
    machine: sql`coalesce((${source})->>'machine',${reported("c", false)}->>'machine')`,
    fields: sql`'source',${source},'reportedOrigin',${origin},'savedByLabel',${label}`,
    author: sql`json_build_object('client',c.saved_by,'clientLabel',${label},
      'source',${source},'reportedOrigin',${origin})`,
  };
});

const describeArchiver = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const { source, reported } = yield* receiptSource(caller, {
    owner: sql`k.owner`,
    key: sql`'archive:'||k.id||':'||a.id`,
    written: writtenKey(sql, sql`a.id`),
    at: sql`k.archived_at`,
  });

  const label = clientLabel(sql, caller, sql`a.archived_by`);

  return sql`(select json_build_object(
      'by',case when a.archived_by is not null then json_build_object('label',${label}) end,
      'source',${source},'reportedOrigin',${reported("a")})
    from library_archives a join library_items k on k.id=a.item_id where k.id=i.archived)`;
});

const latestVersions = (
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  searched: Statement.Fragment,
) => sql`from items i ${latestVersion(sql)} ${totalsOf(sql, reader, sql`v.id`)}
  cross join lateral (${searched}) searched(versions)
  where ${isWhole(sql)} and not i.in_trash and t.files>0`;

const searchedText = (sql: SqlClient.SqlClient) => sql`coalesce(f.visible_text,f.body)`;

const inSomeFile = (sql: SqlClient.SqlClient, reader: LibraryReader, found: Statement.Fragment) =>
  sql`exists (select 1 from ${filesIn(sql, reader, sql`v.id`)} f where ${found})`;

function containing(sql: SqlClient.SqlClient, reader: LibraryReader, text: string) {
  return sql.and(
    searchWords(text).map((word) =>
      sql.or([
        hasPhrase(sql, sql`i.title`, word),
        ...(word.length < shortestTextSearch
          ? []
          : [
              inSomeFile(
                sql,
                reader,
                sql`(${hasPhrase(sql, sql`f.path`, word)} or ${hasPhrase(sql, searchedText(sql), word)})`,
              ),
            ]),
      ]),
    ),
  );
}

export function oneOf(
  sql: SqlClient.SqlClient,
  column: Statement.Fragment,
  choices: ReadonlyArray<string | null>,
) {
  return sql`(${column}=any(${choices.filter(Predicate.isNotNull)}::text[])
    ${choices.includes(null) ? sql`or ${column} is null` : sql``})`;
}

function inFolder(sql: SqlClient.SqlClient, folders: ReadonlyArray<string | null>) {
  const folder = folderInProject(sql);

  return sql`(lower(${folder}) in (
      select lower(name) from unnest(${folders.filter(Predicate.isNotNull)}::text[]) name)
    ${folders.includes(null) ? sql`or ${folder} is null` : sql``})`;
}

const itemsMatching = Effect.fnUntraced(function* (reader: LibraryReader, filter: LibraryFilter) {
  const sql = yield* SqlClient.SqlClient;
  const { text, from, to, projects, kinds, machines, folders, archived, sha256 } = filter;

  const version = sql.and([
    sql`true`,
    ...(text ? [containing(sql, reader, text)] : []),
    ...(from ? [sql`c.at>=${from}::timestamptz`] : []),
    ...(to ? [sql`c.at<${to}::timestamptz`] : []),
    ...(kinds ? [sql`v.kind=any(${kinds}::text[])`] : []),
    ...(machines ? [oneOf(sql, (yield* versionSource()).machine, machines)] : []),
    ...(sha256 ? [inSomeFile(sql, reader, sql`f.sha256=${sha256}`)] : []),
  ]);

  const everyVersion = sha256
    ? sql`select array_agg(v.id) from library_versions v
        join library_changes c on c.id=v.change_id
        where v.item_id=i.id and v.trashed_at is null and not v.released and ${version}`
    : null;

  return {
    source: latestVersions(sql, reader, everyVersion ?? sql`select array[v.id]`),
    matches: sql`i.archived is ${archived ? sql`not null` : sql`null`}
      ${projects ? sql`and ${oneOf(sql, sql`i.project`, projects)}` : sql``}
      ${folders ? sql`and ${inFolder(sql, folders)}` : sql``}
      and ${everyVersion ? sql`searched.versions is not null` : version}`,
  };
});

const oftenMentioned = 3;

function closeness(sql: SqlClient.SqlClient, reader: LibraryReader, text: string) {
  const phrase = phrasePattern(text);
  const often = phrase.repeat(oftenMentioned);

  const everyWord = (column: Statement.Fragment) =>
    sql.and(searchWords(text).map((word) => hasPhrase(sql, column, word)));

  const title = sql`i.title collate pg_c_utf8`;

  const inFile = (found: Statement.Fragment) =>
    sql`exists (select 1 from unnest(searched.versions) one(id)
      cross join lateral ${filesIn(sql, reader, sql`one.id`)} f where ${found})`;

  const inFiles =
    text.length < shortestTextSearch
      ? sql``
      : sql`when ${inFile(everyWord(sql`f.path`))} then 3
        when ${inFile(sql`${searchedText(sql)} collate pg_c_utf8 ilike ${often}`)} then 2
        when ${inFile(hasPhrase(sql, searchedText(sql), text))} then 1`;

  const whole = phrase.slice(1, -1);

  return sql`case when ${title} ilike ${whole} or ${title} ilike ${`${whole}.%`} then 6
    when ${title} ilike ${phrase} then 5
    when ${everyWord(sql`i.title`)} then 4 ${inFiles} else 0 end`;
}

const longerThanAnyTime = 1e14;

function sortKey(
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  { sort, text, projects }: Pick<LibraryRead["Neighbours"], "sort" | "text" | "projects">,
) {
  switch (sort.by) {
    case "saved": {
      const saved = sql`(extract(epoch from c.at)*1000)::bigint`;
      const type = sql`bigint`;

      const putFirst = (rank: Statement.Fragment) => ({
        value: sql`((${rank})*${longerThanAnyTime}::bigint+${saved})`,
        type,
      });

      if (sort.descending && text !== undefined) {
        return putFirst(closeness(sql, reader, text));
      }

      return sort.descending && projects?.length === 1
        ? putFirst(sql`i.pinned::integer`)
        : { value: saved, type };
    }

    case "title":
      return { value: sql`lower(i.title)`, type: sql`text` };
    case "size":
      return { value: sql`t.size`, type: sql`float8` };
    case "files":
      return { value: sql`t.files`, type: sql`integer` };

    default: {
      const _exhaustive: never = sort.by;

      return _exhaustive;
    }
  }
}

function sectionOf(sql: SqlClient.SqlClient, sections: LibrarySections | undefined) {
  if (sections === undefined) {
    return sql`''`;
  }

  const folder = folderInProject(sql);

  const named =
    sections === "folder" ? sql`when ${folder} is not null then '1'||lower(${folder})` : sql``;

  return sql`(case when i.pinned then '0' ${named} else '2' end) collate pg_c_utf8`;
}

export function matchedFile(
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  { text, sha256 }: Pick<LibraryFilter, "text" | "sha256">,
) {
  const files = sql`library_versions m
    cross join lateral ${filesIn(sql, reader, sql`m.id`)} f`;

  if (sha256 !== undefined) {
    return sql`select json_build_object('version',m.number,'path',f.path,'term','','offset',null,'snippet',null) as match
      from ${files} where m.id=any(p.versions) and f.sha256=${sha256} order by m.number desc,f.position limit 1`;
  }

  if (text === undefined || text.length < shortestTextSearch) {
    return sql`select null::json as match`;
  }

  const terms = [...new Set([text, ...searchWords(text)])];
  const found = matchedText(sql, sql`t.term`, searchedText(sql));
  const inText = sql`${searchedText(sql)} collate pg_c_utf8 ilike t.pattern`;

  return sql`select json_build_object('version',m.number,'path',f.path,'term',t.term,
      'offset',case when ${inText} then ${found.offset} end,'snippet',${found.snippet}) as match
    from ${files},unnest(${terms}::text[],${terms.map(phrasePattern)}::text[])
      with ordinality t(term,pattern,place)
    where m.id=any(p.versions) and (${inText} or f.path collate pg_c_utf8 ilike t.pattern)
    order by (${inText}) is not true,t.place,m.number desc,f.position<>coalesce(v.lead,0),f.position limit 1`;
}

function describeVersion(sql: SqlClient.SqlClient, source: Statement.Fragment) {
  return sql`'version',v.number,'kind',v.kind,'savedAt',${isoTime(sql, sql`c.at`)},
    'savedBy',c.saved_by,${source},'size',t.size,'files',t.files,'filesMissing',t.missing`;
}

export const inSearch = <A>(
  text: string | undefined,
  effect: Effect.Effect<A, StorageError, SqlClient.SqlClient>,
) => (text === undefined ? effect : runSearch(withoutWorkers(effect)));

const countArchived = Effect.fnUntraced(function* (reader: LibraryReader, filter: LibraryFilter) {
  const sql = yield* SqlClient.SqlClient;

  const { source, matches } = yield* itemsMatching(reader, { ...filter, archived: true });

  const [{ items }] = yield* sql`with ${openLibrary(sql, reader)}
    select count(*)::integer as items ${source} and ${matches}`.pipe(
    Effect.flatMap(decodeCount),
    (count) => inSearch(filter.text, count),
    sql.withTransaction,
  );

  return { archived: items };
});

export const readItems = Effect.fn("Library.items")(function* (input: LibraryRead["Items"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const { after, sort, sections, text, limit = itemsPerPage } = input;
  const key = sortKey(sql, reader, input);
  const direction = sort.descending ? sql`desc` : sql`asc`;
  const beyond = sort.descending ? sql`<` : sql`>`;

  const { source, matches } = yield* itemsMatching(reader, input);

  const found = yield* sql`with ${openLibrary(sql, reader)}, found as materialized (
      select i.id,v.id as version,searched.versions,${sectionOf(sql, sections)} as section,${key.value} as key ${source} and ${matches}
    ), page as (
      select * from found p
      ${
        after
          ? sql`where p.section>${after.section ?? ""} or (p.section=${after.section ?? ""}
              and (p.key,p.id)${beyond}(${after.key}::${key.type},${after.item}::uuid))`
          : sql``
      }
      order by p.section,p.key ${direction},p.id ${direction} limit ${limit + 1}
    )
    select case when ${sort.by === "title"} then to_json(p.key) else to_json(p.key::text::float8) end as key,p.section,
      i.id as item,json_build_object('path',l.path,'size',l.size) as lead,
      left(l.body,${excerptLength}) as excerpt,
      json_build_object('item',i.id,'title',i.title,'project',i.project,
        'folder',${folderInProject(sql)},'pinned',i.pinned,
        ${describeVersion(sql, (yield* versionSource()).fields)},
        'preview',${hasPreview(sql, reader, sql`v.id`)}) as listing,
      ${describeArchived(sql)} as archived,m.match
    from page p join items i using(id) join library_versions v on v.id=p.version
    join library_changes c on c.id=v.change_id ${totalsOf(sql, reader, sql`v.id`)}
    cross join lateral (select * from ${filesIn(sql, reader, sql`v.id`)} f
      order by f.position<>coalesce(v.lead,0),f.position limit 1) l
    left join lateral (${matchedFile(sql, reader, input)}) m on true
    order by p.section,p.key ${direction},p.id ${direction}`.pipe(
    Effect.flatMap(decodeRows),
    (rows) => inSearch(text, rows),
  );

  const rows = found.slice(0, limit);
  const last = rows.at(-1);

  const others =
    after || input.archived
      ? {}
      : yield* countArchived(reader, input).pipe(
          Effect.catchTag("SearchTimeout", () => Effect.succeed({})),
        );

  return yield* decodePage({
    ...others,
    items: rows.map(({ listing, lead, excerpt, archived, match }) => {
      const mediaType = mediaTypeOf(lead.path);

      return {
        ...listing,
        lead: { ...lead, mediaType },
        excerpt,
        ...(archived && { archived }),
        ...(match && {
          match: { version: match.version, path: match.path, line: matchingLine(match) },
        }),
      };
    }),
    next:
      last && found.length > limit
        ? { key: last.key, item: last.item, ...(sections && { section: last.section }) }
        : null,
  });
}, snapshot);

export const readCounts = Effect.fn("Library.counts")(function* (input: LibraryRead["Counts"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const { source, matches } = yield* itemsMatching(reader, input);

  return yield* sql`with ${openLibrary(sql, reader)}
    select kind,project,folder,machine,count(*)::integer as items,
      ${isoTime(sql, sql`max(saved)`)} as latest from (
      select v.kind,c.at as saved,i.project,${folderInProject(sql)} as folder,${(yield* versionSource()).machine} as machine
      ${source} and ${matches}
    ) found group by kind,project,folder,machine order by kind,project,folder,machine`.pipe(
    Effect.flatMap(decodeCounts),
    (counts) => inSearch(input.text, counts),
  );
}, snapshot);

export const readNeighbours = Effect.fn("Library.neighbours")(function* (
  input: LibraryRead["Neighbours"],
) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const { item, sort, sections } = input;
  const section = sectionOf(sql, sections);
  const key = sortKey(sql, reader, input).value;
  const [forwards, backwards] = sort.descending ? [sql`desc`, sql`asc`] : [sql`asc`, sql`desc`];
  const [later, earlier] = sort.descending ? [sql`<`, sql`>`] : [sql`>`, sql`<`];

  const [current] = yield* sql`with ${openLibrary(sql, reader)}
    select 1 from items i where ${isWhole(sql)} and not i.in_trash and i.id=${item}`;

  if (!current) {
    return yield* new LibraryItemMissing();
  }

  const before = sql`(f.section<h.section
    or (f.section=h.section and (f.key,f.id)${earlier}(h.key,${item}::uuid)))`;

  const { source, matches } = yield* itemsMatching(reader, input);

  const [neighbours] = yield* sql`with ${openLibrary(sql, reader)}, here as (
      select ${section} as section,${key} as key ${source} and i.id=${item}
    ), found as materialized (
      select i.id,${section} as section,${key} as key ${source} and ${matches}
    )
    select
      (select f.id from found f,here h where ${before}
        order by f.section desc,f.key ${backwards},f.id ${backwards} limit 1) as previous,
      (select f.id from found f,here h where f.section>h.section
          or (f.section=h.section and (f.key,f.id)${later}(h.key,${item}::uuid))
        order by f.section,f.key ${forwards},f.id ${forwards} limit 1) as next,
      (select count(*)::integer from found) as total,
      case when exists (select 1 from found where id=${item}) then
        (select 1+count(*)::integer from found f,here h
          where ${before}) end as position`.pipe(Effect.flatMap(decodeNeighbours), (rows) =>
    inSearch(input.text, rows),
  );

  return neighbours;
}, snapshot);

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      version: Schema.Int,
      lead: Schema.Int,
      id: Schema.String,
      trashed: Schema.Boolean,
      details: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

const decodeSize = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ size: Schema.Finite })]),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      path: Schema.String,
      size: Schema.Finite,
      sha256: Schema.String,
      missing: Schema.Boolean,
      isLead: Schema.Boolean,
    }),
  ),
);

export const readItem = Effect.fn("Library.item")(function* (input: LibraryRead["Item"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`with ${openLibrary(sql, reader)}
    select i.id as item,i.title,i.project,${folderInProject(sql)} as folder,i.pinned,
      ${reader.trash ? sql`i.last_version as "lastVersion",` : sql`i.page_storage::json as "pageStorage",`}
      ${isoTime(sql, sql`i.created_at`)} as "createdAt",
      (select ${isoTime(sql, sql`trashed_at`)} from library_items where id=i.trashed) as "trashedAt",
      ${describeArchived(sql)} as archived,${yield* describeArchiver()} as archiver
    from items i where i.id=${input.item} and ${hasVersions(sql)}
      ${reader.trash ? sql`` : sql`and not i.in_trash`}`;

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  const { archived, archiver, ...item } = found;

  const inTrash =
    reader.trash && input.version !== undefined ? sql`or v.number=${input.version}` : sql``;

  const readable = sql`with ${openLibrary(sql, reader)}`;

  const saved = yield* sql`${readable}
    select v.number as version,coalesce(v.lead,0) as lead,v.id,
      v.trashed_at is not null as trashed,
      json_build_object(${describeVersion(sql, (yield* versionSource()).fields)}) as details
    from library_versions v join library_items i on i.id=v.item_id
      join library_changes c on c.id=v.change_id ${totalsOf(sql, reader, sql`v.id`)}
    where v.item_id=${input.item} and not v.released and t.files>0
      and (v.trashed_at is null ${inTrash})
    order by v.number desc`.pipe(Effect.flatMap(decodeVersions));

  const versions = saved.filter(({ trashed }) => !trashed);

  const shown =
    input.version === undefined
      ? versions[0]
      : saved.find(({ version }) => version === input.version);

  if (!shown) {
    return yield* new LibraryVersionMissing();
  }

  const listed = yield* sql`${readable}
    select path,size,sha256,missing,position=${shown.lead} as "isLead"
    from ${filesIn(sql, reader, sql`${shown.id}::uuid`)} f order by position`.pipe(
    Effect.flatMap(decodeFiles),
  );

  const main = listed.find(({ isLead }) => isLead);
  const lead = main ?? listed[0];

  const kept = versions.map(({ id }) => id);

  const [{ size }] = yield* sql`${readable}
    select coalesce(sum(size),0)::float8 as size from (
      select distinct f.id,f.size from unnest(${kept}::uuid[]) one(id)
        cross join lateral ${filesIn(sql, reader, sql`one.id`)} f) held`.pipe(
    Effect.flatMap(decodeSize),
  );

  const [preview] = yield* sql`${readable}
    select 1 where ${hasPreview(sql, reader, sql`${shown.id}::uuid`)}`;

  return yield* decodeItem({
    ...item,
    ...(Predicate.isObject(archived) &&
      Predicate.isObject(archiver) && { archived: { ...archived, ...archiver } }),
    size,
    versions: versions.map(({ details }) => details),
    ...(shown.trashed && { trashedVersion: shown.details }),
    shown: {
      version: shown.version,
      lead: { path: lead.path, size: lead.size, mediaType: mediaTypeOf(lead.path) },
      files: Array.map(listed, ({ isLead: _, ...file }) => ({
        ...file,
        mediaType: mediaTypeOf(file.path),
      })),
      preview: preview !== undefined,
    },
  });
}, snapshot);
