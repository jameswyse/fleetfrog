import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { entriesPerPage } from "@fleetfrog/protocol/library/libraryEntries";
import { searchWords, shortestTextSearch } from "@fleetfrog/protocol/library/searchWords";

import { hasPhrase, phrasePattern } from "../history/searchText.ts";
import { snapshot } from "../persistence/transaction.ts";
import { libraryReader } from "./libraryAccess.ts";
import { currentAuthors, versionSource } from "./libraryAuthors.ts";
import { describeEntries, findFolder, readPage, sortKey } from "./libraryEntries.ts";
import { FoundFile, matchingLine } from "./matchingLine.ts";
import {
  filesIn,
  hasVersions,
  isWhole,
  latestVersion,
  openLibrary,
  visibleComments,
} from "./openLibrary.ts";
import { inFolder, inSearch, matchedFile, oneOf } from "./readLibrary.ts";

import type { Statement } from "effect/sql";

import type { LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";

import type { LibraryReader } from "./libraryAccess.ts";
import type { FoundEntry, PageAsked } from "./libraryEntries.ts";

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

type Scope = Effect.Success<ReturnType<typeof findFolder>>;

const searchableItems = (sql: SqlClient.SqlClient, within: Scope) =>
  sql`left join folders k on k.id=f.kept_in ${within?.kept ? sql`and false` : sql``}
    where not f.in_trash and (not f.in_archive or k.id is null or k.in_archive)`;

const inNotes = (
  sql: SqlClient.SqlClient,
  { text, within }: SearchedText,
  { author, comments }: Pick<Conditions, "author" | "comments">,
) =>
  sql`with hits as (
      select v.item_id,v.change_id from library_changes c join library_versions v on v.change_id=c.id
      where v.trashed_at is null and not v.released and c.note is not null and ${everyWord(sql, text, sql`c.note`)}
      union all
      select item_id,null from ${comments} c where ${everyWord(sql, text, sql`c.text`)}
    )
    select coalesce(k.id,f.id) as unit,array_agg(distinct f.id) filter (where k.id is not null and not f.is_folder) as candidates
    from hits h join items f on f.id=h.item_id ${searchableItems(sql, within)} ${author}
      and not exists (
        select 1 from library_versions folder where folder.item_id=k.id and folder.change_id=h.change_id
          and (folder.trashed_at is not null or folder.released))
    group by coalesce(k.id,f.id)`;

const textOf = (sql: SqlClient.SqlClient) => sql`coalesce(s.visible_text,s.body)`;

const conditions = Effect.fnUntraced(function* (
  reader: LibraryReader,
  input: Search,
  within: Scope,
) {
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

  const tables = input.authors
    ? sql`${openLibrary(sql, reader)}, authored as materialized (
        select id,${within?.kept ? sql`id` : sql`coalesce(kept_in,id)`} as unit
        from (${yield* currentAuthors(archived)}) a where a.maker in
        (select value from jsonb_array_elements(${JSON.stringify(input.authors)}::jsonb))
      )`
    : openLibrary(sql, reader);

  const chosen = sql.and([
    foldersToo ? sql`(${whole} or ${folders})` : whole,
    sql`not i.in_trash`,
    archived ? (text ? sql`i.in_archive` : sql`i.archived=i.id`) : sql`not i.in_archive`,
    ...(within === null
      ? []
      : [sql`i.parent_id in (select id from folders where ${within.id}::uuid=any(inside))`]),
    ...(projects ? [oneOf(sql, sql`i.project`, projects)] : []),
    ...(input.folders ? [inFolder(sql, input.folders)] : []),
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
              cross join lateral ${filesIn(sql, reader, sql`w.id`)} f
              where s.sha256=${sha256} and w.trashed_at is null and f.id=s.id)`,
        ]
      : []),
  ]);

  return {
    tables,
    chosen,
    comments: visibleComments(sql, reader),
    author: input.authors ? sql`and f.id in (select id from authored)` : sql``,
    items: input.authors
      ? sql`items i join (
      select unit,array_agg(id) filter (where id<>unit) as candidates from authored group by unit
    ) a on a.unit=i.id`
      : sql`items i`,
    candidates: input.authors ? sql`a.candidates` : sql`null::uuid[]`,
  };
});

type Conditions = Effect.Success<ReturnType<typeof conditions>>;

const openUnits = (
  sql: SqlClient.SqlClient,
  { tables, chosen, author, items, candidates, comments }: Conditions,
  searched: SearchedText,
) => sql`${tables}, notes as (${inNotes(sql, searched, { author, comments })}), units as (
    select i.id,i.title,i.description,${changed(sql)} as key,coalesce(n.candidates,${candidates}) as candidates,
      (${everyWord(sql, searched.text, sql`concat_ws(' ',i.title,i.description)`)} or n.unit is not null) as named
    from ${items} left join notes n on n.unit=i.id where ${chosen}
  ), files as (
    select f.id,coalesce(k.id,f.id) as unit,case when k.id is null then f.title
      else array_to_string(f.names[cardinality(k.names)+1:]||f.title,'/') end as path
    from items f ${searchableItems(sql, searched.within)} and not f.is_folder ${author}
  )`;

const describedBy = (sql: SqlClient.SqlClient) => sql`concat_ws(' ',u.title,u.description,f.path)`;

interface SearchedText {
  readonly owner: LibraryReader["owner"];
  readonly text: string;
  readonly common: boolean;
  readonly within: Scope;
}

const inText = (sql: SqlClient.SqlClient, { owner, text }: Pick<SearchedText, "owner" | "text">) =>
  sql.and([
    sql`exists (select 1 from library_items i where i.id=s.item_id and i.owner=${owner})`,
    ...searchWords(text).map((word) =>
      word.length < shortestTextSearch ? sql`false` : hasPhrase(sql, textOf(sql), word),
    ),
  ]);

const likelyFiles = (sql: SqlClient.SqlClient, searched: SearchedText) => sql`likely as (
    select s.item_id as id from library_versions s where ${inText(sql, searched)}
    union
    select f.id from units u join files f on f.unit=u.id
      where ${sql.or(searchWords(searched.text).map((word) => hasPhrase(sql, describedBy(sql), word)))}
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

  return sql`select u.id,${rankOfText}::integer as rank,u.key,array_agg(f.id) filter (where f.id<>u.id) as candidates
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
      when ${everyWord(sql, text, sql`title`)} then 1 else 2 end as rank,key,candidates
    from units where named`;
}

const isCommon = Effect.fnUntraced(function* (searched: Pick<SearchedText, "owner" | "text">) {
  const sql = yield* SqlClient.SqlClient;

  const beyondFew = yield* sql`select 1 from library_versions s where ${inText(sql, searched)}
    offset ${fewMatches} limit 1`;

  return beyondFew.length > 0;
});

const findText = Effect.fnUntraced(function* (
  units: Statement.Fragment,
  searched: SearchedText,
  { after, limit = entriesPerPage }: PageAsked,
) {
  const sql = yield* SqlClient.SqlClient;
  const { text, common } = searched;
  const asked = { after, limit };
  const named = byName(sql, text);

  if (common) {
    const start =
      after?.rank === rankOfText
        ? sql`and (key,id)<(${after.key}::float8,${after.id}::uuid)`
        : sql``;

    const newest = yield* readPage(
      sql`${units},looked as materialized (select * from units where not named ${start}
        order by key desc,id desc limit ${newestLooked})`,
      sql`${named} union all ${withText(sql, { units: sql`looked`, among: sql`files` }, text)}`,
      asked,
      byNewest,
    );

    if (newest.next) {
      return newest;
    }
  }

  return yield* readPage(
    sql`${units},${likelyFiles(sql, searched)}`,
    sql`${named} union all ${amongLikely(sql, text)}`,
    asked,
    byNewest,
  );
});

const findEntries = Effect.fnUntraced(function* (
  reader: LibraryReader,
  scope: Conditions,
  searched: SearchedText | undefined,
  { after, limit, archived, sort }: Search,
) {
  const sql = yield* SqlClient.SqlClient;

  if (!searched) {
    const key = sort
      ? sortKey(sql, reader, sort.by, archived ? sql`i.archived_at` : undefined)
      : changed(sql);

    return yield* readPage(
      scope.tables,
      sql`select i.id,0 as rank,${key} as key,${scope.candidates} as candidates from ${scope.items} where ${scope.chosen}`,
      { after, limit },
      sort ?? byNewest,
    );
  }

  return yield* findText(openUnits(sql, scope, searched), searched, { after, limit });
});

const countArchived = Effect.fnUntraced(function* (
  scope: Conditions,
  searched: SearchedText | undefined,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ entries }] = yield* (
    searched
      ? sql`with ${openUnits(sql, scope, searched)},${
          searched.common ? sql`likely as (select id from files)` : likelyFiles(sql, searched)
        }
          select ((select count(*) from units where named)+(
            select count(*) from (${amongLikely(sql, searched.text)}) t))::integer as entries`
      : sql`with ${scope.tables}
          select count(*)::integer as entries from ${scope.items} where ${scope.chosen}`
  ).pipe(Effect.flatMap(decodeCount));

  return entries;
});

const readMatches = Effect.fnUntraced(function* (
  reader: LibraryReader,
  page: readonly FoundEntry[],
  { text, sha256 }: Search,
) {
  const sql = yield* SqlClient.SqlClient;

  const versions = sha256
    ? sql`array(select id from library_versions
        where item_id=i.id and trashed_at is null and not released)`
    : sql`array[v.id]`;

  const selected = page.map(({ id, candidates }) => ({
    id,
    candidates: sha256 ? null : candidates,
  }));

  const rows = yield* sql`with ${openLibrary(sql, reader)}
    select i.id,coalesce(m.match,case when p.candidates is not null then (
      select json_build_object('version',v.number,'path',f.path,'term','','offset',null,'snippet',null)
      from ${filesIn(sql, reader, sql`v.id`)} f where f.file=any(p.candidates)
      order by f.position<>coalesce(v.lead,0),f.position limit 1
    ) end) as match from items i ${latestVersion(sql)}
      join jsonb_to_recordset(${JSON.stringify(selected)}::jsonb) hit(id uuid,candidates uuid[]) on hit.id=i.id
      cross join lateral (select ${versions} as versions,hit.candidates) p
      left join lateral (${matchedFile(
        sql,
        reader,
        {
          ...(text !== undefined && { text }),
          ...(sha256 !== undefined && { sha256 }),
        },
        sql`(p.candidates is null or f.file=any(p.candidates))`,
      )}) m on true
    where ${hasVersions(sql)}`.pipe(Effect.flatMap(decodeMatches));

  return new Map(
    rows.map(({ id, match }) => [
      id,
      match && { version: match.version, path: match.path, line: matchingLine(match) },
    ]),
  );
});

export const searchLibrary = Effect.fn("Library.search")(function* (
  input: Search,
  { countArchive = true }: { readonly countArchive?: boolean } = {},
) {
  const reader = yield* libraryReader;
  const { text, sha256, archived = false, after } = input;
  const folder = input.in ? yield* findFolder(reader, input.in) : undefined;

  if (folder === null) {
    return { entries: [], next: null };
  }

  const within = folder ?? null;
  const scope = yield* conditions(reader, input, within);

  const searched =
    text === undefined
      ? undefined
      : {
          owner: reader.owner,
          text,
          within,
          common: yield* inSearch(text, isCommon({ owner: reader.owner, text })),
        };

  const { page, next } = yield* inSearch(text, findEntries(reader, scope, searched, input));
  const ids = page.map(({ id }) => id);

  const matches =
    text === undefined && sha256 === undefined && !page.some(({ candidates }) => candidates)
      ? new Map<string, null>()
      : yield* inSearch(text, readMatches(reader, page, input));

  const entries = yield* describeEntries(reader, ids);

  const others: { readonly archived?: number } =
    !countArchive || after || archived
      ? {}
      : yield* inSearch(
          text,
          countArchived(yield* conditions(reader, { ...input, archived: true }, within), searched),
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
