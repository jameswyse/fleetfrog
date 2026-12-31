import { Effect, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryFileContent,
  LibraryFileMissing,
  LibraryVersion,
  type LibraryRead,
} from "@fleetfrog/protocol/library/libraryItem";

import { hasImageSignature } from "../images/isSupportedImage.ts";
import { transaction } from "../persistence/transaction.ts";
import { requireLibrary } from "./installedLibrary.ts";
import { libraryReader, type LibraryReader } from "./libraryAccess.ts";
import { LibraryStorage, type FileRange } from "./libraryStorage.ts";
import { filesIn, hasVersions, openLibrary } from "./openLibrary.ts";
import { readableText } from "./saveContents.ts";

const textPageBytes = 32 * 1024;
const longestContinuation = 3;
const largestImageBytes = 3_750_000;

const isImageType = Schema.is(ImageMediaType);

const VersionNumber = Schema.FiniteFromString.pipe(Schema.decodeTo(LibraryVersion.fields.version));

export const VersionAddress = Schema.Struct({
  item: LibraryVersion.fields.item,
  version: VersionNumber,
});

export const VersionFile = Schema.Struct({
  path: Schema.String,
  size: Schema.Finite,
  sha256: Schema.String,
  copies: Schema.Array(
    Schema.Struct({ item: Schema.String, folder: Schema.String, path: Schema.String }),
  ),
});
export type VersionFile = typeof VersionFile.Type;

const decodeFile = Schema.decodeUnknownEffect(Schema.Array(VersionFile));

export const openVersion = (
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  { item, version }: LibraryVersion,
) => sql`with ${openLibrary(sql, reader)}, opened as (
    select v.id,v.change_id,i.title,i.is_folder,coalesce(v.lead,0) as lead
    from items i join library_versions v on v.item_id=i.id
    where i.id=${item} and v.number=${version} and ${hasVersions(sql)}
      ${reader.trash ? sql`` : sql`and not i.in_trash and v.trashed_at is null and not v.released`}
  )`;

export const openedFiles = (sql: SqlClient.SqlClient, reader: LibraryReader) =>
  sql`opened o cross join lateral ${filesIn(sql, reader, sql`o.id`)} f`;

export const copiesOf = (sql: SqlClient.SqlClient) => sql`array(
  select json_build_object('item',item_id,'folder',folder,'path',path)
  from library_stored_files where version_id=f.id order by folder,path)`;

export const findFile = Effect.fnUntraced(function* (
  reader: LibraryReader,
  version: LibraryVersion,
  path: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [file] = yield* sql`${openVersion(sql, reader, version)}
    select f.path,f.size,f.sha256,${copiesOf(sql)} as copies
    from ${openedFiles(sql, reader)} where not o.is_folder or f.path=${path}`.pipe(
    Effect.flatMap(decodeFile),
  );

  return file;
});

export const readStored = Effect.fnUntraced(function* (
  { copies, size }: VersionFile,
  range: FileRange,
) {
  const storage = yield* LibraryStorage;

  for (const copy of copies) {
    const content = yield* storage.read({ ...copy, size }, range);

    if (content !== null) {
      return content;
    }
  }

  yield* requireLibrary;

  return null;
});

export const readBytes = Effect.fnUntraced(function* (file: VersionFile, range: FileRange) {
  const content = yield* readStored(file, range);

  return content === null
    ? yield* new LibraryFileMissing()
    : Buffer.concat(yield* Stream.runCollect(content));
}, Effect.scoped);

const isInsideCharacter = (byte: number | undefined) =>
  byte !== undefined && (byte & 0b1100_0000) === 0b1000_0000;

const readText = Effect.fnUntraced(function* (file: VersionFile, offset: number) {
  const start = Math.min(offset, file.size);
  const length = Math.min(textPageBytes + 1, file.size - start);
  const bytes = yield* readBytes(file, { start, length });
  let end = Math.min(bytes.byteLength, textPageBytes);
  const shortest = end - longestContinuation;

  while (end > shortest && isInsideCharacter(bytes[end])) {
    end -= 1;
  }

  const text = readableText([bytes.subarray(0, end)]);
  const next = start + end < file.size ? start + end : null;

  return text === null ? null : LibraryFileContent.cases.Text.make({ text, next });
});

const describeOnly = (file: VersionFile) =>
  readBytes(file, { start: 0, length: 0 }).pipe(Effect.as(null));

const readImage = Effect.fnUntraced(function* (file: VersionFile, mediaType: ImageMediaType) {
  if (file.size > largestImageBytes) {
    return yield* describeOnly(file);
  }

  const image = { mediaType, data: yield* readBytes(file, { start: 0, length: file.size }) };

  return hasImageSignature(image) ? LibraryFileContent.cases.Image.make(image) : null;
});

export const readContent = Effect.fn("Library.readContent")(function* ({
  path,
  offset = 0,
  ...version
}: LibraryRead["File"]) {
  const file = yield* libraryReader.pipe(
    Effect.flatMap((reader) => findFile(reader, version, path)),
    transaction,
  );

  if (file?.path !== path) {
    return yield* new LibraryFileMissing();
  }

  const mediaType = mediaTypeOf(path);

  if (mediaType === "application/pdf") {
    return yield* describeOnly(file);
  }

  return yield* isImageType(mediaType) ? readImage(file, mediaType) : readText(file, offset);
});
