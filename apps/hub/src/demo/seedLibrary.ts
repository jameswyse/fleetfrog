import { readFile } from "node:fs/promises";
import path from "node:path";

import { Array as Arr, DateTime, Effect, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { claimLibrary } from "../library/installedLibrary.ts";
import { LibraryStorage } from "../library/libraryStorage.ts";
import { describeFiles, keepsBody, readableText } from "../library/saveContents.ts";
import { visibleText } from "../library/visibleText.ts";
import { demoClientId } from "./demoClient.ts";
import { DemoFleet } from "./demoFleet.ts";
import { demoLibraryItems, libraryItemId, librarySaveId } from "./demoLibrary.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

import type { DemoLibraryFile, DemoLibraryItem, DemoLibraryVersion } from "./demoLibrary.ts";

const sources = path.join(import.meta.dirname, "library");

const ago = (hours: number) =>
  Effect.map(DateTime.now, (now) =>
    DateTime.formatIso(DateTime.subtract(now, { minutes: Math.round(hours * 60) })),
  );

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
  const { machineIds } = yield* DemoFleet;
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
    ...(yield* describeFiles(
      Arr.map(stored, ({ path: name }) => name),
      null,
      (position) => Effect.succeed(stored[position]?.body ?? null),
    )),
    saved_by: demoClientId,
    reported_origin: demo.savedOn
      ? JSON.stringify({ app: "FleetFrog CLI", machine: machineIds.get(demo.savedOn) ?? null })
      : null,
    saved_at: yield* ago(hoursAgo),
  })}`;

  yield* sql`insert into library_files ${sql.insert(
    Arr.map(stored, (file, position) => ({
      ...file,
      visible_text: visibleText(file.path, file.body),
      save_id: save,
      position,
      received: true,
    })),
  )}`;
});

const seedItem = Effect.fnUntraced(function* (demo: DemoLibraryItem) {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;
  const { title, project, folder = null, pinned = false, trashedHoursAgo, versions } = demo;

  yield* sql`insert into library_items ${sql.insert({
    id: libraryItemId(demo),
    owner,
    project_id: project === null ? null : uuidFrom("project", project),
    title,
    folder,
    pinned,
    last_version: versions.length,
    created_at: yield* ago(Arr.headNonEmpty(versions).hoursAgo),
    trashed_at: trashedHoursAgo === undefined ? null : yield* ago(trashedHoursAgo),
  })}`;

  yield* Effect.forEach(versions, (version, index) => seedVersion(demo, version, index + 1));
});

const seedArchive = Effect.fnUntraced(function* (demo: DemoLibraryItem) {
  const sql = yield* SqlClient.SqlClient;
  const { archived } = demo;

  if (archived !== undefined) {
    yield* sql`insert into library_archives ${sql.insert({
      item_id: libraryItemId(demo),
      archived_at: yield* ago(archived.hoursAgo),
      archived_by: demoClientId,
      reason: archived.reason,
      replaced_by: libraryItemId(archived.replacement),
    })}`;
  }
});

export const seedLibrary = claimLibrary.pipe(
  Effect.andThen(Effect.forEach(demoLibraryItems, seedItem, { concurrency: 6, discard: true })),
  Effect.andThen(Effect.forEach(demoLibraryItems, seedArchive, { discard: true })),
);
