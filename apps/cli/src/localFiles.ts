import { createHash } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import path from "node:path";

import { Effect, FileSystem, Stream } from "effect";

import { LocalFileUnreadable, NothingToSave } from "@fleetfrog/client-tools/clientFailure";

export interface LocalFile {
  readonly path: string;
  readonly source: string;
}

const unreadable = (source: string) => new LocalFileUnreadable({ path: source });

const isHidden = (name: string) => name.startsWith(".");

const filesInFolder = Effect.fnUntraced(function* (folder: string) {
  const files: LocalFile[] = [];
  const leftOut: string[] = [];
  const folders = [folder];

  for (const current of folders) {
    const entries = yield* Effect.tryPromise({
      try: () => nodeFs.readdir(current, { withFileTypes: true }),
      catch: () => unreadable(current),
    });

    for (const entry of entries) {
      const source = path.join(current, entry.name);

      if (isHidden(entry.name) || !(entry.isFile() || entry.isDirectory())) {
        leftOut.push(source);
      } else if (entry.isDirectory()) {
        folders.push(source);
      } else {
        files.push({ path: path.relative(folder, source).split(path.sep).join("/"), source });
      }
    }
  }

  return { files: files.toSorted((a, b) => (a.path < b.path ? -1 : 1)), leftOut };
});

export const findFiles = Effect.fnUntraced(function* (sources: readonly string[]) {
  const fs = yield* FileSystem.FileSystem;

  const found = yield* Effect.forEach(sources, (source) =>
    fs.stat(source).pipe(
      Effect.mapError(() => unreadable(source)),
      Effect.flatMap(({ type }) =>
        type === "Directory"
          ? filesInFolder(source)
          : Effect.succeed({ files: [{ path: path.basename(source), source }], leftOut: [] }),
      ),
    ),
  );

  const files = found.flatMap((item) => item.files);

  if (files.length === 0) {
    return yield* new NothingToSave();
  }

  return { files, leftOut: found.flatMap((item) => item.leftOut) };
});

export function contentCheck() {
  const hash = createHash("sha256");
  let size = 0;

  return {
    add: (chunk: Uint8Array) =>
      Effect.sync(() => {
        size += chunk.byteLength;
        hash.update(chunk);
      }),
    finish: Effect.sync(() => ({ size, sha256: hash.digest("hex") })),
  };
}

export const describeContents = Effect.fnUntraced(function* (source: string) {
  const fs = yield* FileSystem.FileSystem;
  const contents = contentCheck();

  yield* Stream.runForEach(fs.stream(source), contents.add).pipe(
    Effect.mapError(() => unreadable(source)),
  );

  return yield* contents.finish;
});
