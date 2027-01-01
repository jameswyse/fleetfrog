import { Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryOpened } from "@fleetfrog/protocol/library/libraryEntries";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryItemMissing, LibraryVersionMissing } from "@fleetfrog/protocol/library/libraryItem";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { snapshot, transaction } from "../persistence/transaction.ts";
import { libraryReader, type LibraryReader } from "./libraryAccess.ts";
import { versionSource } from "./libraryAuthors.ts";
import { describeContents, describeEntries } from "./libraryEntries.ts";
import { filesIn, hasPreview, hasVersions, openLibrary, totalsOf } from "./openLibrary.ts";

import type { LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";

const decodeOpened = Schema.decodeUnknownEffect(LibraryOpened);

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      createdAt: Schema.String,
      trashedAt: Schema.NullOr(Schema.String),
      hasVersions: Schema.Boolean,
      pageValues: Schema.Unknown,
    }),
  ),
);

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      number: Schema.Int,
      lead: Schema.Int,
      trashed: Schema.Boolean,
      preview: Schema.Boolean,
      details: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(Schema.String),
      version: Schema.NullOr(Schema.Int),
      path: Schema.String,
      size: Schema.Finite,
      sha256: Schema.NullOr(Schema.String),
      missing: Schema.Boolean,
      deleted: Schema.Boolean,
      isLead: Schema.Boolean,
    }),
  ),
);

const readShown = Effect.fnUntraced(function* (
  reader: LibraryReader,
  { id, version }: LibraryTreeRead["Entry"],
  shownOnly: boolean,
) {
  const sql = yield* SqlClient.SqlClient;

  const trashedToo = reader.trash && version !== undefined ? sql`or v.number=${version}` : sql``;

  const saved = yield* sql`with ${openLibrary(sql, reader)}
    select v.id,v.number,coalesce(v.lead,0) as lead,v.trashed_at is not null as trashed,
      ${hasPreview(sql, reader, sql`v.id`)} as preview,
      json_build_object(${describeContents(sql, yield* versionSource())}) as details
    from library_versions v join library_items i on i.id=v.item_id
      join library_changes c on c.id=v.change_id ${totalsOf(sql, reader, sql`v.id`)}
    where v.item_id=${id} and not v.released and (v.trashed_at is null ${trashedToo})
      ${shownOnly && version !== undefined ? sql`and v.number=${version}` : sql``}
    order by v.number desc ${shownOnly ? sql`limit 1` : sql``}`.pipe(
    Effect.flatMap(decodeVersions),
  );

  const versions = saved.flatMap(({ trashed, details }) => (trashed ? [] : details));

  const shown =
    version === undefined
      ? saved.find(({ trashed }) => !trashed)
      : saved.find(({ number }) => number === version);

  if (!shown) {
    return version === undefined ? { versions, shown: null } : yield* new LibraryVersionMissing();
  }

  const files = yield* sql`with ${openLibrary(sql, reader)}
    select f.file as id,f.number as version,f.path,f.size,nullif(f.sha256,'') as sha256,f.missing,
      f.id is null as deleted,f.position=${shown.lead} as "isLead"
    from ${filesIn(sql, reader, sql`${shown.id}::uuid`)} f order by f.position`.pipe(
    Effect.flatMap(decodeFiles),
  );

  const main =
    files.find(({ isLead }) => isLead) ??
    (reader.projects === "all" && !reader.excludeTrash ? files[0] : undefined);

  return {
    versions,
    shown: {
      version: shown.number,
      files: files.map(({ isLead: _, ...file }) => ({
        ...file,
        mediaType: mediaTypeOf(file.path),
      })),
      lead: main?.path ?? null,
      preview: shown.preview,
    },
  };
});

export const openFromLibrary = Effect.fn("Library.open")(function* (
  input: LibraryTreeRead["Entry"],
  mode: "history" | "shown" = "history",
) {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`with ${openLibrary(sql, reader)}
    select ${isoTime(sql, sql`i.created_at`)} as "createdAt",
      (select ${isoTime(sql, sql`trashed_at`)} from library_items where id=i.trashed) as "trashedAt",
      ${hasVersions(sql)} as "hasVersions",i.page_storage::json as "pageValues"
    from items i where i.id=${input.id} ${reader.trash ? sql`` : sql`and not i.in_trash`}`.pipe(
    Effect.flatMap(decodeItems),
  );

  const [entry] = yield* describeEntries(reader, [input.id]);

  if (!found || !entry) {
    return yield* new LibraryItemMissing();
  }

  const { hasVersions: versioned, pageValues, ...times } = found;

  return yield* decodeOpened({
    entry,
    ...times,
    ...(versioned || input.version !== undefined
      ? yield* readShown(reader, input, mode === "shown")
      : { versions: [], shown: null }),
    ...(Predicate.isNotNullish(pageValues) && { pageValues }),
  });
}, snapshot);

export const recordOpened = Effect.fnUntraced(function* (id: string, where: "dashboard" | "chat") {
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`with ${openLibrary(sql, reader)}
    update library_items set opened_at=clock_timestamp(),opened_in=${where}
    where id=(select coalesce(i.kept_in,i.id) from items i where i.id=${id} and not i.in_trash)`;
}, transaction);

export const markOpened = Effect.fn("Library.markOpened")(function* ({
  id,
}: Pick<LibraryTreeRead["Entry"], "id">) {
  yield* requireOwner;
  yield* recordOpened(id, "dashboard");
});
