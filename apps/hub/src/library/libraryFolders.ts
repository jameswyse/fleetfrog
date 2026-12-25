import { Array, Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryFolder } from "@fleetfrog/protocol/library/libraryItem";

import { isArchived } from "./archivedItems.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

const decodeFolders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ folder: LibraryFolder })),
);

export const folderOf = (sql: SqlClient.SqlClient) =>
  sql`case when i.project_id is not null then i.folder end`;

export function inFolder(sql: SqlClient.SqlClient, folders: ReadonlyArray<string | null>) {
  const folder = folderOf(sql);

  return sql`(lower(${folder}) in (
      select lower(name) from unnest(${folders.filter(Predicate.isNotNull)}::text[]) name)
    ${folders.includes(null) ? sql`or ${folder} is null` : sql``})`;
}

export const lockFolders = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended(${`library folders ${owner}`},0))`;
});

export const findFolder = Effect.fnUntraced(function* (
  owner: UserId,
  project: string | null,
  folder: string | null,
) {
  if (project === null || folder === null) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const [used] = yield* sql`select folder from library_items
    where owner=${owner} and project_id=${project} and lower(folder)=lower(${folder}) limit 1`.pipe(
    Effect.flatMap(decodeFolders),
  );

  return used?.folder ?? null;
});

export const resolveFolder = Effect.fnUntraced(function* (
  owner: UserId,
  project: string | null,
  folder: string | null,
) {
  return project === null ? null : ((yield* findFolder(owner, project, folder)) ?? folder);
});

export const suggestFolders = Effect.fnUntraced(function* (
  owner: UserId,
  { project, folder }: Extract<LibrarySave["to"], { _tag: "New" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select distinct i.folder from library_items i
    where i.owner=${owner} and i.project_id=${project} and i.folder is not null
      and i.last_version>0 and i.trashed_at is null and not ${isArchived(sql)}
    order by i.folder`.pipe(Effect.flatMap(decodeFolders));

  const folders = found.map(({ folder: name }) => name);
  const chosen = folder?.toLowerCase();
  const reused = folders.some((name) => name.toLowerCase() === chosen);

  return !reused && Array.isReadonlyArrayNonEmpty(folders) ? { folders } : {};
});
