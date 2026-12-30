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
import { hasPhrase, matchedText, phrasePattern, runSearch } from "../history/searchText.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { recordsAbout } from "../projects/projectRecords.ts";
import { describeArchived, describeArchiver, isArchived } from "./archivedItems.ts";
import { clientLabel, libraryReader, openItems } from "./libraryAccess.ts";
import { folderOf, inFolder } from "./libraryFolders.ts";
import { FoundFile, matchingLine } from "./matchingLine.ts";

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
  owner: sql`i.owner`,
  key: sql`'library:'||i.id||':'||v.save_id`,
  written: writtenKey(sql, sql`v.save_id`),
  at: sql`v.started_at`,
});

const versionSource = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const { source, reported } = yield* receiptSource(caller, versionReceipt(sql));
  const origin = reported("v");

  return {
    machine: sql`coalesce((${source})->>'machine',${reported("v", false)}->>'machine')`,
    fields: sql`'source',${source},'reportedOrigin',${origin},'savedByLabel',${clientLabel(sql, caller, sql`v.saved_by`)}`,
  };
});

const versionTotals = (sql: SqlClient.SqlClient) => sql`cross join lateral (
  select sum(f.size)::float8 as size,count(*)::integer as files,bool_or(f.missing) as missing
  from library_files f where f.save_id=v.save_id) t`;

const latestVersions = (
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  searched: Statement.Fragment,
) => sql`from library_items i
  cross join lateral (
    select * from library_versions where item_id=i.id and number is not null and trashed_at is null
    order by number desc limit 1
  ) v ${versionTotals(sql)} cross join lateral (${searched}) searched(saves,titles)
  where ${openItems(sql, reader)} and i.trashed_at is null`;

const searchedText = (sql: SqlClient.SqlClient) => sql`coalesce(f.visible_text,f.body)`;

const inSomeFile = (sql: SqlClient.SqlClient, found: Statement.Fragment) =>
  sql`exists (select 1 from library_files f where f.save_id=v.save_id and ${found})`;

function containing(
  sql: SqlClient.SqlClient,
  text: string,
  titles: ReadonlyArray<Statement.Fragment>,
) {
  return sql.and(
    searchWords(text).map((word) =>
      sql.or([
        ...titles.map((title) => hasPhrase(sql, title, word)),
        ...(word.length < shortestTextSearch
          ? []
          : [
              inSomeFile(
                sql,
                sql`(${hasPhrase(sql, sql`f.path`, word)} or ${hasPhrase(sql, searchedText(sql), word)})`,
              ),
            ]),
      ]),
    ),
  );
}

function oneOf(
  sql: SqlClient.SqlClient,
  column: Statement.Fragment,
  choices: ReadonlyArray<string | null>,
) {
  return sql`(${column}=any(${choices.filter(Predicate.isNotNull)}::text[])
    ${choices.includes(null) ? sql`or ${column} is null` : sql``})`;
}

const aboutItem = (
  sql: SqlClient.SqlClient,
  { projects }: LibraryReader,
  kind: "decision" | "result",
) => recordsAbout(sql, kind, projects, sql`s.item_id=i.id and s.trashed_at is null`);

const decisionsAbout = (sql: SqlClient.SqlClient, reader: LibraryReader) =>
  sql`(select coalesce(json_agg(d order by d.sequence desc),'[]')
    from (${aboutItem(sql, reader, "decision")}) d)`;

const itemsMatching = Effect.fnUntraced(function* (reader: LibraryReader, filter: LibraryFilter) {
  const sql = yield* SqlClient.SqlClient;
  const { text, from, to, projects, kinds, machines, folders, archived } = filter;
  const { confirmed, sha256 } = filter;

  const version = sql.and([
    sql`true`,
    ...(text
      ? [containing(sql, text, confirmed ? [sql`i.title`, sql`r.title`] : [sql`i.title`])]
      : []),
    ...(from ? [sql`v.saved_at>=${from}::timestamptz`] : []),
    ...(to ? [sql`v.saved_at<${to}::timestamptz`] : []),
    ...(kinds ? [sql`v.kind=any(${kinds}::text[])`] : []),
    ...(machines ? [oneOf(sql, (yield* versionSource()).machine, machines)] : []),
    ...(sha256 ? [inSomeFile(sql, sql`f.sha256=${sha256}`)] : []),
  ]);

  const everyVersion = sha256
    ? sql`select array_agg(v.save_id),array[i.title] from library_versions v
        where v.item_id=i.id and v.number is not null and v.trashed_at is null and ${version}`
    : null;

  const confirmedVersions = confirmed
    ? sql`select array_agg(v.save_id),array_agg(r.title)||i.title from (${aboutItem(sql, reader, "result")}) r
        join library_versions v using(save_id) where r.confirmed and ${version}`
    : null;

  const searched = confirmedVersions ?? everyVersion;

  return {
    source: latestVersions(sql, reader, searched ?? sql`select array[v.save_id],array[i.title]`),
    matches: sql`${archived ? sql`` : sql`not`} ${isArchived(sql)}
      ${projects ? sql`and ${oneOf(sql, sql`i.project_id`, projects)}` : sql``}
      ${folders ? sql`and ${inFolder(sql, folders)}` : sql``}
      and ${searched ? sql`searched.saves is not null` : version}`,
  };
});

const oftenMentioned = 3;

function closeness(sql: SqlClient.SqlClient, text: string) {
  const phrase = phrasePattern(text);
  const often = phrase.repeat(oftenMentioned);

  const everyWord = (column: Statement.Fragment) =>
    sql.and(searchWords(text).map((word) => hasPhrase(sql, column, word)));

  const inTitle = (found: Statement.Fragment) =>
    sql`exists (select 1 from unnest(searched.titles) named(title) where ${found})`;

  const title = sql`title collate pg_c_utf8`;

  const inFile = (found: Statement.Fragment) =>
    sql`exists (select 1 from library_files f where f.save_id=any(searched.saves) and ${found})`;

  const inFiles =
    text.length < shortestTextSearch
      ? sql``
      : sql`when ${inFile(everyWord(sql`f.path`))} then 3
        when ${inFile(sql`${searchedText(sql)} collate pg_c_utf8 ilike ${often}`)} then 2
        when ${inFile(hasPhrase(sql, searchedText(sql), text))} then 1`;

  return sql`case when ${inTitle(sql`${title} ilike ${phrase.slice(1, -1)}`)} then 6
    when ${inTitle(sql`${title} ilike ${phrase}`)} then 5
    when ${inTitle(everyWord(sql`title`))} then 4 ${inFiles} else 0 end`;
}

const longerThanAnyTime = 1e14;

function sortKey(
  sql: SqlClient.SqlClient,
  { sort, text, projects }: Pick<LibraryRead["Neighbours"], "sort" | "text" | "projects">,
) {
  switch (sort.by) {
    case "saved": {
      const saved = sql`(extract(epoch from v.saved_at)*1000)::bigint`;
      const type = sql`bigint`;

      const putFirst = (rank: Statement.Fragment) => ({
        value: sql`((${rank})*${longerThanAnyTime}::bigint+${saved})`,
        type,
      });

      if (sort.descending && text !== undefined) {
        return putFirst(closeness(sql, text));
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

  const folder = folderOf(sql);

  const named =
    sections === "folder" ? sql`when ${folder} is not null then '1'||lower(${folder})` : sql``;

  return sql`(case when i.pinned then '0' ${named} else '2' end) collate pg_c_utf8`;
}

function matchedFile(
  sql: SqlClient.SqlClient,
  { text, sha256 }: Pick<LibraryFilter, "text" | "sha256">,
) {
  if (sha256 !== undefined) {
    return sql`select json_build_object('version',m.number,'path',f.path,'term','','offset',null,'snippet',null) as match
      from library_files f join library_versions m using(save_id)
      where f.save_id=any(p.saves) and f.sha256=${sha256} order by m.number desc,f.position limit 1`;
  }

  if (text === undefined || text.length < shortestTextSearch) {
    return sql`select null::json as match`;
  }

  const terms = [...new Set([text, ...searchWords(text)])];
  const found = matchedText(sql, sql`t.term`, searchedText(sql));
  const inText = sql`${searchedText(sql)} collate pg_c_utf8 ilike t.pattern`;

  return sql`select json_build_object('version',m.number,'path',f.path,'term',t.term,
      'offset',case when ${inText} then ${found.offset} end,'snippet',${found.snippet}) as match
    from library_files f join library_versions m using(save_id),unnest(${terms}::text[],${terms.map(phrasePattern)}::text[])
      with ordinality t(term,pattern,place)
    where f.save_id=any(p.saves) and (${inText} or f.path collate pg_c_utf8 ilike t.pattern)
    order by (${inText}) is not true,t.place,m.number desc,f.position<>v.lead,f.position limit 1`;
}

function describeVersion(sql: SqlClient.SqlClient, source: Statement.Fragment) {
  return sql`'version',v.number,'kind',v.kind,'savedAt',${isoTime(sql, sql`v.saved_at`)},
    'savedBy',v.saved_by,${source},'size',t.size,'files',t.files,'filesMissing',t.missing`;
}

const search = <A>(
  text: string | undefined,
  effect: Effect.Effect<A, StorageError, SqlClient.SqlClient>,
) => (text === undefined ? effect : runSearch(effect));

const countArchived = Effect.fnUntraced(function* (reader: LibraryReader, filter: LibraryFilter) {
  const sql = yield* SqlClient.SqlClient;

  const { source, matches } = yield* itemsMatching(reader, { ...filter, archived: true });

  const [{ items }] = yield* sql`select count(*)::integer as items ${source} and ${matches}`.pipe(
    Effect.flatMap(decodeCount),
    (count) => search(filter.text, count),
    sql.withTransaction,
  );

  return { archived: items };
});

export const readItems = Effect.fn("Library.items")(function* (input: LibraryRead["Items"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const { after, sort, sections, text, limit = itemsPerPage } = input;
  const key = sortKey(sql, input);
  const direction = sort.descending ? sql`desc` : sql`asc`;
  const beyond = sort.descending ? sql`<` : sql`>`;

  const { source, matches } = yield* itemsMatching(reader, input);

  const found = yield* sql`with found as materialized (
      select i.id,v.save_id,searched.saves,${sectionOf(sql, sections)} as section,${key.value} as key ${source} and ${matches}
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
      json_build_object('item',i.id,'title',i.title,'project',i.project_id,
        'folder',${folderOf(sql)},'pinned',i.pinned,
        ${describeVersion(sql, (yield* versionSource()).fields)},
        'results',(select coalesce(json_agg(json_build_object('record',r.record,'title',r.title,
            'confirmed',r.confirmed,'version',r.version,'filesMissing',exists (
              select 1 from library_files f where f.save_id=r.save_id and f.missing))
            order by r.sequence desc),'[]')
          from (select *,row_number() over (order by sequence desc) as place
            from (${aboutItem(sql, reader, "result")}) found) r where r.confirmed or r.place=1),
        'decisions',${decisionsAbout(sql, reader)},
        'preview',exists (select 1 from library_previews where save_id=v.save_id)) as listing,
      ${describeArchived(sql, reader)} as archived,m.match
    from page p join library_items i using(id) join library_versions v using(save_id)
    ${versionTotals(sql)} join library_files l on l.save_id=v.save_id and l.position=v.lead
    left join lateral (${matchedFile(sql, input)}) m on true
    order by p.section,p.key ${direction},p.id ${direction}`.pipe(
    Effect.flatMap(decodeRows),
    (rows) => search(text, rows),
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
}, transaction);

export const readCounts = Effect.fn("Library.counts")(function* (input: LibraryRead["Counts"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const { source, matches } = yield* itemsMatching(reader, input);

  return yield* sql`select kind,project,folder,machine,count(*)::integer as items,
      ${isoTime(sql, sql`max(saved)`)} as latest from (
      select v.kind,v.saved_at as saved,i.project_id as project,${folderOf(sql)} as folder,${(yield* versionSource()).machine} as machine
      ${source} and ${matches}
    ) found group by kind,project,folder,machine order by kind,project,folder,machine`.pipe(
    Effect.flatMap(decodeCounts),
    (counts) => search(input.text, counts),
  );
}, transaction);

export const readNeighbours = Effect.fn("Library.neighbours")(function* (
  input: LibraryRead["Neighbours"],
) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const { item, sort, sections } = input;
  const section = sectionOf(sql, sections);
  const key = sortKey(sql, input).value;
  const [forwards, backwards] = sort.descending ? [sql`desc`, sql`asc`] : [sql`asc`, sql`desc`];
  const [later, earlier] = sort.descending ? [sql`<`, sql`>`] : [sql`>`, sql`<`];

  const [current] = yield* sql`select 1 from library_items i
    where ${openItems(sql, reader)} and i.trashed_at is null and i.id=${item}`;

  if (!current) {
    return yield* new LibraryItemMissing();
  }

  const before = sql`(f.section<h.section
    or (f.section=h.section and (f.key,f.id)${earlier}(h.key,${item}::uuid)))`;

  const { source, matches } = yield* itemsMatching(reader, input);

  const [neighbours] = yield* sql`with here as (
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
    search(input.text, rows),
  );

  return neighbours;
}, transaction);

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      version: Schema.Int,
      size: Schema.Finite,
      lead: Schema.Int,
      save: Schema.String,
      trashed: Schema.Boolean,
      details: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      path: Schema.String,
      size: Schema.Finite,
      sha256: Schema.String,
      missing: Schema.Boolean,
    }),
  ),
);

export const readItem = Effect.fn("Library.item")(function* (input: LibraryRead["Item"]) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const [found] =
    yield* sql`select id as item,title,project_id as project,${folderOf(sql)} as folder,pinned,
      ${reader.trash ? sql`last_version as "lastVersion",` : sql`page_storage::json as "pageStorage",`}
      ${isoTime(sql, sql`created_at`)} as "createdAt",${isoTime(sql, sql`trashed_at`)} as "trashedAt",
      ${decisionsAbout(sql, reader)} as decisions,
      ${describeArchived(sql, reader)} as archived,${yield* describeArchiver()} as archiver
    from library_items i where ${openItems(sql, reader)} and i.id=${input.item}
      ${reader.trash ? sql`` : sql`and i.trashed_at is null`} for share`;

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  const { archived, archiver, ...item } = found;

  const inTrash =
    reader.trash && input.version !== undefined ? sql`or v.number=${input.version}` : sql``;

  const saved = yield* sql`select v.number as version,v.lead,v.save_id as save,t.size,
      v.trashed_at is not null as trashed,
      json_build_object(${describeVersion(sql, (yield* versionSource()).fields)},
        'results',(select coalesce(json_agg(r order by r.sequence desc),'[]')
          from (${recordsAbout(sql, "result", reader.projects, sql`s.save_id=v.save_id`)}) r)) as details
    from library_versions v join library_items i on i.id=v.item_id ${versionTotals(sql)}
    where v.item_id=${input.item} and v.number is not null and (v.trashed_at is null ${inTrash})
    order by v.number desc`.pipe(Effect.flatMap(decodeVersions));

  const versions = saved.filter(({ trashed }) => !trashed);

  const shown =
    input.version === undefined
      ? versions[0]
      : saved.find(({ version }) => version === input.version);

  if (!shown) {
    return yield* new LibraryVersionMissing();
  }

  const files = Array.map(
    yield* sql`select path,size::float8 as size,sha256,missing from library_files
      where save_id=${shown.save} order by position`.pipe(Effect.flatMap(decodeFiles)),
    (file) => ({ ...file, mediaType: mediaTypeOf(file.path) }),
  );

  const lead = files[shown.lead] ?? files[0];
  const [preview] = yield* sql`select 1 from library_previews where save_id=${shown.save}`;

  return yield* decodeItem({
    ...item,
    ...(Predicate.isObject(archived) &&
      Predicate.isObject(archiver) && { archived: { ...archived, ...archiver } }),
    size: versions.reduce((sum, { size }) => sum + size, 0),
    versions: versions.map(({ details }) => details),
    ...(shown.trashed && { trashedVersion: shown.details }),
    shown: {
      version: shown.version,
      lead: { path: lead.path, size: lead.size, mediaType: lead.mediaType },
      files,
      preview: preview !== undefined,
    },
  });
}, transaction);
