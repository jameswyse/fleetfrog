import { createZipArchive, ZipEntry } from "node:zlib";

import { NodeStream } from "@effect/platform-node";
import { Effect, Predicate, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryFileMissing, LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import { LibraryStorage } from "./libraryStorage.ts";
import { openVersion, VersionFile } from "./versionFiles.ts";

import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

import type { LibraryReader } from "./libraryAccess.ts";

const longestTitle = 60;

const unreadable = () => new LibraryUnavailable({ reason: "Unreadable" });

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...VersionFile.fields,
      title: Schema.String,
      savedAt: Schema.Date,
      missing: Schema.Boolean,
    }),
  ),
);

export function zipFolder(title: string, version: number) {
  const plain = title
    .toWellFormed()
    .replace(/[\p{C}\p{Z}<>:"/\\|?*]+/gu, " ")
    .replace(/^[\s.]+/u, "");

  const short = Array.from(plain).slice(0, longestTitle).join("").trim();

  return `${short || "Library item"} v${version}`;
}

export const findVersionFiles = Effect.fnUntraced(function* (
  reader: LibraryReader,
  version: LibraryVersion,
) {
  const sql = yield* SqlClient.SqlClient;

  const files =
    yield* sql`select i.title,v.saved_at as "savedAt",v.item_id as item,v.folder,f.path,f.size::float8 as size,
      f.sha256,f.missing
    from ${openVersion(sql, reader, version)}
    join library_files f on f.save_id=v.save_id order by f.position`.pipe(
      Effect.flatMap(decodeFiles),
    );

  const [first] = files;

  if (!first || files.some(({ missing, path }) => missing || isInGitFolder(path))) {
    return yield* new LibraryFileMissing();
  }

  return { folder: zipFolder(first.title, version.version), savedAt: first.savedAt, files };
});

export const zipFiles = Effect.fnUntraced(function* ({
  folder,
  savedAt,
  files,
}: Effect.Success<ReturnType<typeof findVersionFiles>>) {
  const storage = yield* LibraryStorage;

  const contentOf = (file: VersionFile) =>
    storage
      .read(file, { start: 0, length: file.size })
      .pipe(
        Effect.filterOrFail(Predicate.isNotNull, unreadable),
        Stream.unwrap,
        Stream.toAsyncIterable,
      );

  return NodeStream.fromReadable<Uint8Array, LibraryUnavailable>({
    evaluate: () =>
      createZipArchive(
        files.map((file) =>
          ZipEntry.createStream(`${folder}/${file.path}`, contentOf(file), {
            method: "store",
            modified: savedAt,
          }),
        ),
      ),
    onError: unreadable,
  });
});
