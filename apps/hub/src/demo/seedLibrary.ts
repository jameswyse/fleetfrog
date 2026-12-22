import { readFile } from "node:fs/promises";
import path from "node:path";

import { Array as Arr, DateTime, Effect, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { claimLibrary } from "../library/installedLibrary.ts";
import { LibraryStorage } from "../library/libraryStorage.ts";
import { describeFiles, keepsBody, readableText } from "../library/saveContents.ts";
import { demoLibraryItems, libraryItemId, librarySaveId } from "./demoLibrary.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

import type { DemoLibraryFile, DemoLibraryItem, DemoLibraryVersion } from "./demoLibrary.ts";

const sources = path.join(import.meta.dirname, "library");

const storeFile = Effect.fnUntraced(function* (
  version: { readonly item: string; readonly folder: string },
  file: DemoLibraryFile,
) {
  const storage = yield* LibraryStorage;
  const content = yield* Effect.promise(() => readFile(path.join(sources, file.source)));
  const about = { path: file.path, size: content.byteLength };

  const { sha256, place } = yield* storage.receive(
    { ...about, sha256: null },
    Stream.succeed(content),
  );

  yield* place(version);

  return { ...about, sha256, body: keepsBody(about) ? readableText([content]) : null };
}, Effect.scoped);

const seedVersion = Effect.fnUntraced(function* (
  demo: DemoLibraryItem,
  { hoursAgo, files }: DemoLibraryVersion,
  number: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const item = libraryItemId(demo);
  const save = librarySaveId(demo, number);
  const folder = uuidFrom("library folder", save);
  const stored = yield* Effect.forEach(files, (file) => storeFile({ item, folder }, file));

  yield* sql`insert into library_versions ${sql.insert({
    save_id: save,
    item_id: item,
    folder,
    number,
    expected: number - 1,
    request: "demo",
    ...describeFiles(stored, null),
    saved_by: uuidFrom("demo client"),
    saved_at: DateTime.formatIso(DateTime.subtract(now, { minutes: Math.round(hoursAgo * 60) })),
  })}`;

  yield* sql`insert into library_files ${sql.insert(
    Arr.map(stored, (file, position) => ({ ...file, save_id: save, position, received: true })),
  )}`;
});

export const seedLibrary = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;
  const now = yield* DateTime.now;

  const ago = (hours: number) =>
    DateTime.formatIso(DateTime.subtract(now, { minutes: Math.round(hours * 60) }));

  yield* claimLibrary;

  for (const demo of demoLibraryItems) {
    const { title, project, trashedHoursAgo, versions } = demo;

    yield* sql`insert into library_items ${sql.insert({
      id: libraryItemId(demo),
      owner,
      project_id: project === null ? null : uuidFrom("project", project),
      title,
      last_version: versions.length,
      created_at: ago(Arr.headNonEmpty(versions).hoursAgo),
      trashed_at: trashedHoursAgo === undefined ? null : ago(trashedHoursAgo),
    })}`;

    yield* Effect.forEach(versions, (version, index) => seedVersion(demo, version, index + 1));
  }
});
