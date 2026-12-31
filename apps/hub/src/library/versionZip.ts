import { createZipArchive, ZipEntry } from "node:zlib";

import { NodeStream } from "@effect/platform-node";
import { Effect, Predicate, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryFileMissing, LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";
import { copiesOf, openedFiles, openVersion, readStored, VersionFile } from "./versionFiles.ts";
import { zipPaths, zipRootName } from "./zipNames.ts";

import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

import type { LibraryReader } from "./libraryAccess.ts";
import type { LibraryStorage } from "./libraryStorage.ts";

const longestTitle = 60;

const unreadable = () => new LibraryUnavailable({ reason: "Unreadable" });

interface ZipFile extends VersionFile {
  readonly segments: readonly string[];
  readonly savedAt: Date;
}

interface ZipManifest {
  readonly folder: string;
  readonly files: readonly ZipFile[];
}

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...VersionFile.fields,
      title: Schema.String,
      savedAt: Schema.DateFromString,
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

  const files = yield* sql`${openVersion(sql, reader, version)}
    select o.title,${isoTime(sql, sql`c.at`)} as "savedAt",f.path,f.size,f.sha256,f.missing,
      ${copiesOf(sql)} as copies
    from ${openedFiles(sql, reader)} join library_changes c on c.id=o.change_id
    where f.id is not null order by f.position`.pipe(Effect.flatMap(decodeFiles));

  const [first] = files;

  if (!first || files.some(({ missing, path }) => missing || isInGitFolder(path))) {
    return yield* new LibraryFileMissing();
  }

  return {
    folder: zipRootName(zipFolder(first.title, version.version)),
    files: files.map((file) => ({ ...file, segments: file.path.split("/") })),
  };
});

export const zipFiles = Effect.fnUntraced(function* ({ folder, files }: ZipManifest) {
  const context = yield* Effect.context<LibraryStorage | SqlClient.SqlClient>();

  const contentOf = (file: VersionFile) =>
    readStored(file, { start: 0, length: file.size }).pipe(
      Effect.filterOrFail(Predicate.isNotNull, unreadable),
      Stream.unwrap,
      Stream.provideContext(context),
      NodeStream.toReadableNever,
    );

  return NodeStream.fromReadable<Uint8Array, LibraryUnavailable>({
    evaluate: () => {
      const pathOf = zipPaths(folder);

      return createZipArchive(
        (function* () {
          for (const file of files) {
            yield ZipEntry.createStream(pathOf(file.segments), contentOf(file), {
              method: "store",
              modified: file.savedAt,
            });
          }
        })(),
      );
    },
    chunkSize: 1,
    onError: unreadable,
  });
});
