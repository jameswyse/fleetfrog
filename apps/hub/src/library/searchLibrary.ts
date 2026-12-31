import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { entriesPerPage } from "@fleetfrog/protocol/library/libraryEntries";
import { searchWords, shortestTextSearch } from "@fleetfrog/protocol/library/searchWords";

import { hasPhrase, phrasePattern } from "../history/searchText.ts";
import { snapshot } from "../persistence/transaction.ts";
import { libraryReader } from "./libraryAccess.ts";
import { currentAuthors, versionSource } from "./libraryAuthors.ts";
import { describeEntries, findFolder, readPage } from "./libraryEntries.ts";
import { FoundFile, matchingLine } from "./matchingLine.ts";
import { hasVersions, isWhole, latestVersion, openLibrary } from "./openLibrary.ts";
import { inSearch, matchedFile, oneOf } from "./readLibrary.ts";

import type { Statement } from "effect/sql";

import type { LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";

import type { LibraryReader } from "./libraryAccess.ts";
import type { PageAsked } from "./libraryEntries.ts";

type Search = LibraryTreeRead["Search"];

const newestLooked = 3000;
const fewMatches = 500;
const rankOfText = 3;
const byNewest = { by: "changed", descending: true } as const;

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ entries: Schema.Int })]),
);

const decodeMatches = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, match: Schema.NullOr(FoundFile) })),
);

const changed = (sql: SqlClient.SqlClient) => sql`(extract(epoch from i.changed_at)*1000)::float8`;

const everyWord = (sql: SqlClient.SqlClient, text: string, searched: Statement.Fragment) =>
  sql.and(searchWords(text).map((word) => hasPhrase(sql, searched, word)));

const inNames = (sql: SqlClient.SqlClient, text: string) =>
  sql`(${everyWord(sql, text, sql`concat_ws(' ',i.title,i.description)`)} or i.id in (
    select v.item_id from library_changes c join library_versions v on v.change_id=c.id
    where c.note is not null and ${everyWord(sql, text, sql`c.note`)}) or i.id in (
    select coalesce(t.kept_in,t.id) from library_comments c join items t on t.id=c.item_id
    left join folders kept on kept.id=t.kept_in
    where not t.in_trash and (t.kept_in is null or not t.in_archive or kept.in_archive) and ${everyWord(sql, text, sql`c.text`)}))`;

const textOf = (sql: SqlClient.SqlClient) => sql`coalesce(s.visible_text,s.body)`;

type Scope = Effect.Success<ReturnType<typeof findFolder>>;

const conditions = Effect.fnUntraced(function* (input: Search, within: Scope) {
  const sql = yield* SqlClient.SqlClient;
  const { text, projects, kinds, machines, pinned, archived = false, from, to, sha256 } = input;

  const saved = [
    ...(from ? [sql`c.at>=${from}::timestamptz`] : []),
    ...(to ? [sql`c.at<${to}::timestamptz`] : []),
    ...(kinds ? [sql`v.kind=any(${kinds}::text[])`] : []),
    ...(machines ? [oneOf(sql, (yield* versionSource()).machine, machines)] : []),
  ];

  const foldersToo = saved.length === 0 && !sha256 && (text || pinned || archived);
  const whole = within?.kept ? sql`not i.is_folder` : isWhole(sql);
  const folders = within?.kept ? sql`i.is_folder` : sql`(i.is_folder and not i.in_kept)`;

  return sql.and([
    foldersToo ? sql`(${whole} or ${folders})` : whole,
    sql`not i.in_trash`,
    ...(input.authors
      ? [
          sql`i.id in (select id from (${yield* currentAuthors(archived)}) a where a.maker in
      (select value from jsonb_array_elements(${JSON.stringify(input.authors)}::jsonb)))`,
        ]
      : []),
    archived ? (text ? sql`i.in_archive` : sql`i.archived=i.id`) : sql`not i.in_archive`,
    ...(within === null
      ? []
      : [sql`i.parent_id in (select id from folders where ${within.id}::uuid=any(inside))`]),
    ...(projects ? [oneOf(sql, sql`i.project`, projects)] : []),
    ...(pinned === undefined ? [] : [sql`i.pinned=${pinned}`]),
    ...(saved.length === 0
      ? []
      : [sql`exists (select 1 from (select 1) one ${latestVersion(sql)} where ${sql.and(saved)})`]),
    ...(sha256
      ? [
          sql`i.id in (
            select item_id from library_versions
              where sha256=${sha256} and trashed_at is null and not released
            union all
            select w.item_id from library_versions s
              join library_folder_files l on l.file_version_id=s.id
              join library_versions w on w.id=l.version_id
              where s.sha256=${sha256} and w.trashed_at is null)`,
        ]
      : []),
  ]);
});

const openUnits = (
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  chosen: Statement.Fragment,
  text: string,
) => sql`${openLibrary(sql, reader)}, units as (
    select i.id,i.title,i.description,${changed(sql)} as key,${inNames(sql, text)} as named
    from items i where ${chosen}
  )`;

const files = (sql: SqlClient.SqlClient, within: Scope) => sql`files as (
    select f.id,coalesce(k.id,f.id) as unit,case when k.id is null then f.title
      else array_to_string(f.names[cardinality(k.names)+1:]||f.title,'/') end as path
    from items f left join folders k on k.id=f.kept_in ${within?.kept ? sql`and false` : sql``}
    where not f.is_folder and not f.in_trash
      and (not f.in_archive or k.id is null or k.in_archive)
  )`;

const describedBy = (sql: SqlClient.SqlClient) => sql`concat_ws(' ',u.title,u.description,f.path)`;

interface SearchedText {
  readonly text: string;
  readonly common: boolean;
  readonly within: Scope;
}

const inText = (sql: SqlClient.SqlClient, text: string) =>
  sql.and(
    searchWords(text).map((word) =>
      word.length < shortestTextSearch ? sql`false` : hasPhrase(sql, textOf(sql), word),
    ),
  );

const likelyFiles = (sql: SqlClient.SqlClient, text: string) => sql`likely as (
    select s.item_id as id from library_versions s where ${inText(sql, text)}
    union
    select f.id from units u join files f on f.unit=u.id
      where ${sql.or(searchWords(text).map((word) => hasPhrase(sql, describedBy(sql), word)))}
  )`;

const withText = (
  sql: SqlClient.SqlClient,
  { units, among }: { readonly units: Statement.Fragment; readonly among: Statement.Fragment },
  text: string,
) => {
  const found = searchWords(text).map((word) =>
    sql.or([
      hasPhrase(sql, describedBy(sql), word),
      ...(word.length < shortestTextSearch ? [] : [hasPhrase(sql, textOf(sql), word)]),
    ]),
  );

  return sql`select u.id,${rankOfText}::integer as rank,u.key
    from ${units} u join ${among} f on f.unit=u.id cross join lateral (
      select visible_text,body from library_versions where item_id=f.id and trashed_at is null
        and not released order by number desc limit 1
    ) s where not u.named and ${sql.and(found)}
    group by u.id,u.key`;
};

const amongLikely = (sql: SqlClient.SqlClient, text: string) =>
  withText(
    sql,
    { units: sql`units`, among: sql`(select f.* from likely join files f using(id))` },
    text,
  );

function byName(sql: SqlClient.SqlClient, text: string) {
  const whole = phrasePattern(text).slice(1, -1);
  const title = sql`title collate pg_c_utf8`;

  return sql`select id,case when ${title} ilike ${whole} or ${title} ilike ${`${whole}.%`} then 0
      when ${everyWord(sql, text, sql`title`)} then 1 else 2 end as rank,key
    from units where named`;
}

const isCommon = Effect.fnUntraced(function* (text: string) {
  const sql = yield* SqlClient.SqlClient;

  const beyondFew = yield* sql`select 1 from library_versions s where ${inText(sql, text)}
    offset ${fewMatches} limit 1`;

  return beyondFew.length > 0;
});

const findText = Effect.fnUntraced(function* (
  units: Statement.Fragment,
  { text, common, within }: SearchedText,
  { after, limit = entriesPerPage }: PageAsked,
) {
  const sql = yield* SqlClient.SqlClient;
  const asked = { after, limit };
  const named = byName(sql, text);

  if (common) {
    const start =
      after?.rank === rankOfText
        ? sql`and (key,id)<(${after.key}::float8,${after.id}::uuid)`
        : sql``;

    const newest = yield* readPage(
      sql`${units},${files(sql, within)},looked as materialized (select * from units where not named ${start}
        order by key desc,id desc limit ${newestLooked})`,
      sql`${named} union all ${withText(sql, { units: sql`looked`, among: sql`files` }, text)}`,
      asked,
      byNewest,
    );

    if (newest.next || newest.page.length === limit) {
      return newest;
    }
  }

  return yield* readPage(
    sql`${units},${files(sql, within)},${likelyFiles(sql, text)}`,
    sql`${named} union all ${amongLikely(sql, text)}`,
    asked,
    byNewest,
  );
});

const findEntries = Effect.fnUntraced(function* (
  reader: LibraryReader,
  chosen: Statement.Fragment,
  searched: SearchedText | undefined,
  { after, limit }: Search,
) {
  const sql = yield* SqlClient.SqlClient;

  if (!searched) {
    return yield* readPage(
      openLibrary(sql, reader),
      sql`select i.id,0 as rank,${changed(sql)} as key from items i where ${chosen}`,
      { after, limit },
      byNewest,
    );
  }

  return yield* findText(openUnits(sql, reader, chosen, searched.text), searched, { after, limit });
});

const countArchived = Effect.fnUntraced(function* (
  reader: LibraryReader,
  chosen: Statement.Fragment,
  searched: SearchedText | undefined,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ entries }] = yield* (
    searched
      ? sql`with ${openUnits(sql, reader, chosen, searched.text)},${files(sql, searched.within)},${
          searched.common ? sql`likely as (select id from files)` : likelyFiles(sql, searched.text)
        }
          select ((select count(*) from units where named)+(
            select count(*) from (${amongLikely(sql, searched.text)}) t))::integer as entries`
      : sql`with ${openLibrary(sql, reader)}
          select count(*)::integer as entries from items i where ${chosen}`
  ).pipe(Effect.flatMap(decodeCount));

  return entries;
});

const readMatches = Effect.fnUntraced(function* (
  reader: LibraryReader,
  ids: readonly string[],
  { text, sha256 }: Search,
) {
  const sql = yield* SqlClient.SqlClient;

  const versions = sha256
    ? sql`array(select id from library_versions
        where item_id=i.id and trashed_at is null and not released)`
    : sql`array[v.id]`;

  const rows = yield* sql`with ${openLibrary(sql, reader)}
    select i.id,m.match from items i ${latestVersion(sql)}
      cross join lateral (select ${versions} as versions) p
      left join lateral (${matchedFile(sql, reader, {
        ...(text !== undefined && { text }),
        ...(sha256 !== undefined && { sha256 }),
      })}) m on true
    where i.id=any(${ids}::uuid[]) and ${hasVersions(sql)}`.pipe(Effect.flatMap(decodeMatches));

  return new Map(
    rows.map(({ id, match }) => [
      id,
      match && { version: match.version, path: match.path, line: matchingLine(match) },
    ]),
  );
});

export const searchLibrary = Effect.fn("Library.search")(function* (input: Search) {
  const reader = yield* libraryReader;
  const { text, sha256, archived = false, after } = input;
  const folder = input.in ? yield* findFolder(reader, input.in) : undefined;

  if (folder === null) {
    return { entries: [], next: null };
  }

  const within = folder ?? null;
  const chosen = yield* conditions(input, within);

  const searched =
    text === undefined
      ? undefined
      : { text, within, common: yield* inSearch(text, isCommon(text)) };

  const { page, next } = yield* inSearch(text, findEntries(reader, chosen, searched, input));
  const ids = page.map(({ id }) => id);

  const matches =
    text === undefined && sha256 === undefined
      ? new Map<string, null>()
      : yield* inSearch(text, readMatches(reader, ids, input));

  const entries = yield* describeEntries(reader, ids);

  const others: { readonly archived?: number } =
    after || archived
      ? {}
      : yield* inSearch(
          text,
          countArchived(reader, yield* conditions({ ...input, archived: true }, within), searched),
        ).pipe(
          Effect.map((archivedToo) => ({ archived: archivedToo })),
          Effect.catchTag("SearchTimeout", () => Effect.succeed({})),
        );

  return {
    ...others,
    entries: entries.flatMap((entry) => {
      const match = matches.get(entry.id);

      return sha256 !== undefined && !match ? [] : { ...entry, ...(match && { match }) };
    }),
    next,
  };
}, snapshot);
