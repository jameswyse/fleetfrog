import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryFolders, mostRecent } from "@fleetfrog/protocol/library/libraryEntries";
import { LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { snapshot } from "../persistence/transaction.ts";
import { libraryReader } from "./libraryAccess.ts";
import { versionSource } from "./libraryAuthors.ts";
import { countFiles, describeEntries, findFolder, opensTo, readPage } from "./libraryEntries.ts";
import { hasVersions, isWhole, latestVersion, openLibrary, totalsOf } from "./openLibrary.ts";

import type {
  LibraryEntry,
  LibraryRecent,
  LibraryTreeRead,
} from "@fleetfrog/protocol/library/libraryEntries";

const mostFolded = 500;

const decodeFolders = Schema.decodeUnknownEffect(LibraryFolders);

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Int })]),
);

const decodeRecent = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      at: Schema.String,
      why: Schema.Literals(["saved", "opened", "shown"]),
      together: Schema.String,
    }),
  ),
);

export const readFolders = Effect.fn("Library.folders")(function* () {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${openLibrary(sql, reader)}
    select i.id,i.title as name,i.description,i.parent_id as parent,i.project,i.pinned,
      i.keep_together as "keepTogether",${opensTo(sql)} as "opensTo",
      i.in_archive as archived,coalesce(n.files,0) as files,
      ${isoTime(sql, sql`i.created_at`)} as "createdAt",
      ${isoTime(sql, sql`coalesce(n.changed_at,i.changed_at)`)} as "changedAt"
    from items i left join ${countFiles(sql, sql`select id from folders`)} n on n.id=i.id
    where i.is_folder and not i.in_trash
    order by cardinality(i.names),lower(i.title),i.id`.pipe(Effect.flatMap(decodeFolders));
}, snapshot);

export const readFolder = Effect.fn("Library.folder")(function* (
  input: LibraryTreeRead["Folder"],
  mode: "full" | "activeByName" = "full",
) {
  const reader = yield* libraryReader;
  const activeByName = mode === "activeByName";
  const folder = input.in && (yield* findFolder(reader, input.in));

  if (folder === null) {
    return { folder: null, entries: [], archived: 0, next: null };
  }

  if (activeByName && folder?.archived) {
    return yield* new LibraryItemMissing();
  }

  const sql = yield* SqlClient.SqlClient;
  const { sort, archived = false } = input;
  const tables = openLibrary(sql, reader);

  const inside = sql`${
    folder ? sql`i.parent_id=any(${[folder.id]}::uuid[])` : sql`i.parent_id is null and i.is_folder`
  } ${folder?.trashed ? sql`` : sql`and not i.in_trash`}`;

  const asArchived = folder?.archived ? sql`false` : sql`i.in_archive`;

  const key = {
    name: sql`lower(i.title)`,
    changed: sql`(extract(epoch from i.changed_at)*1000)::float8`,
    size: sql`coalesce((select t.size from (select id from library_versions
        where item_id=i.id and trashed_at is null and not released and ${hasVersions(sql)}
        order by number desc limit 1) v ${totalsOf(sql, reader, sql`v.id`)}),0)`,
  }[sort.by];

  const ordinaryFolder = input.keptTogetherAsFiles
    ? sql`i.is_folder and not i.keep_together`
    : sql`i.is_folder`;

  const rank = activeByName
    ? sql`0`
    : sql`case when i.pinned then 0 when ${ordinaryFolder} then 1 else 2 end`;

  const { page, next } = yield* readPage(
    tables,
    sql`select i.id,${rank} as rank,
        ${key} as key
      from items i where ${inside} and ${archived ? asArchived : sql`not ${asArchived}`}`,
    input,
    sort,
  );

  const [{ count }] = activeByName
    ? [{ count: 0 }]
    : yield* sql`with ${tables}
        select count(*)::integer as count from items i where ${inside} and ${asArchived}`.pipe(
        Effect.flatMap(decodeCount),
      );

  const described = yield* describeEntries(reader, [
    ...(folder ? [folder.id] : []),
    ...page.map(({ id }) => id),
  ]);

  return {
    folder: (folder && described[0]) ?? null,
    entries: folder ? described.slice(1) : described,
    archived: count,
    next,
  };
}, snapshot);

type Row = Effect.Success<ReturnType<typeof decodeRecent>>[number];

const foldTogether = (rows: readonly Row[]) =>
  [...Map.groupBy(rows, ({ together }) => together).values()].slice(0, mostRecent);

export const readRecent = Effect.fn("Library.recent")(function* () {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  const { source } = yield* versionSource();

  const rows = yield* sql`with ${openLibrary(sql, reader)}, newest as (
      select i.id,i.changed_at,i.opened_at,i.opened_in,
        greatest(i.changed_at,i.opened_at) as at from items i
      where ${isWhole(sql)} and not i.in_archive and not i.in_trash
      order by greatest(i.changed_at,i.opened_at) desc,i.id limit ${mostFolded}
    )
    select n.id,${isoTime(sql, sql`n.at`)} as at,s.why,
      case when s.why='saved' then coalesce((${source})->>'session',c.id::text)
        else n.id::text end as together
    from newest n join items i on i.id=n.id ${latestVersion(sql)}
      cross join lateral (select case when n.at=n.changed_at then 'saved'
        when n.opened_in='chat' then 'shown' else 'opened' end as why) s
    order by n.at desc,n.id`.pipe(Effect.flatMap(decodeRecent));

  const groups = foldTogether(rows);

  const entries = new Map(
    (yield* describeEntries(
      reader,
      groups.flatMap((group) => group.map(({ id }) => id)),
    )).map((entry) => [entry.id, entry]),
  );

  return groups.flatMap((group): LibraryRecent => {
    const [first, ...others] = group.flatMap(({ id }): LibraryEntry | [] => entries.get(id) ?? []);
    const [newest] = group;

    return newest && first ? [{ at: newest.at, why: newest.why, entries: [first, ...others] }] : [];
  });
}, snapshot);
