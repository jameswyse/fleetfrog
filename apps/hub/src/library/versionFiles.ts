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
import { libraryReader, openItems, type LibraryReader } from "./libraryAccess.ts";
import { LibraryStorage, type FileRange } from "./libraryStorage.ts";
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

const decodeFile = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item: Schema.String,
      folder: Schema.String,
      path: Schema.String,
      size: Schema.Finite,
      sha256: Schema.String,
    }),
  ),
);

export type VersionFile = Effect.Success<ReturnType<typeof decodeFile>>[number];

export const openVersion = (
  sql: SqlClient.SqlClient,
  reader: LibraryReader,
  { item, version }: LibraryVersion,
) => sql`library_versions v join library_items i on i.id=v.item_id
  and ${openItems(sql, reader)} ${reader.trash ? sql`` : sql`and i.trashed_at is null and v.trashed_at is null`}
  and i.id=${item} and v.number=${version}`;

export const findFile = Effect.fnUntraced(function* (
  reader: LibraryReader,
  version: LibraryVersion,
  path: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [file] = yield* sql`select v.item_id as item,v.folder,f.path,f.size::float8 as size,f.sha256
    from ${openVersion(sql, reader, version)}
    join library_files f on f.save_id=v.save_id and f.path=${path}`.pipe(
    Effect.flatMap(decodeFile),
  );

  return file;
});

export const readBytes = Effect.fnUntraced(function* (file: VersionFile, range: FileRange) {
  const storage = yield* LibraryStorage;
  const content = yield* storage.read(file, range);

  if (content === null) {
    yield* requireLibrary;

    return yield* new LibraryFileMissing();
  }

  return Buffer.concat(yield* Stream.runCollect(content));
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

  if (!file) {
    return yield* new LibraryFileMissing();
  }

  const mediaType = mediaTypeOf(path);

  if (mediaType === "application/pdf") {
    return yield* describeOnly(file);
  }

  return yield* isImageType(mediaType) ? readImage(file, mediaType) : readText(file, offset);
});
