import { readFile } from "node:fs/promises";
import path from "node:path";

import { Array as Arr, DateTime, Effect, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { claimLibrary } from "../library/installedLibrary.ts";
import { LibraryStorage } from "../library/libraryStorage.ts";
import { openTree } from "../library/libraryTree.ts";
import { keepsBody, readableText } from "../library/saveContents.ts";
import { saveItem } from "../library/saveItem.ts";
import { visibleText } from "../library/visibleText.ts";
import { writeChange } from "../library/writeChange.ts";
import { transaction } from "../persistence/transaction.ts";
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
  const { userId: owner } = yield* DemoVisitor;
  const { title, project, folder, savedOn } = demo;
  const item = libraryItemId(demo);
  const id = librarySaveId(demo, number);
  const uploadFolder = uuidFrom("library folder", id);
  const at = yield* ago(hoursAgo);

  const origin = savedOn
    ? JSON.stringify({ app: "FleetFrog CLI", machine: machineIds.get(savedOn) ?? null })
    : null;

  const stored = yield* Effect.forEach(files, (file) =>
    storeFile({ item, folder: uploadFolder }, file),
  );

  yield* sql`insert into library_uploads ${sql.insert({
    id,
    owner,
    item_id: item,
    folder: uploadFolder,
    plan: "{}",
    request: "demo",
    token_hash: id,
    expires_at: at,
  })}`;
  yield* sql`insert into library_upload_files ${sql.insert(
    Arr.map(stored, (file, position) => ({
      ...file,
      visible_text: visibleText(file.path, file.body),
      upload_id: id,
      position,
      received: true,
    })),
  )}`;

  const tree = yield* openTree(owner);
  yield* saveItem(
    tree,
    number === 1
      ? {
          _tag: "New",
          title,
          project: project === null ? null : uuidFrom("project", project),
          ...(folder !== undefined && { folder }),
        }
      : { _tag: "Version", item, expectedVersion: number - 1 },
    {
      id: item,
      files: Arr.map(files, ({ path: name }, position) => ({
        path: name,
        position,
        sameAs: null,
      })),
    },
  );
  yield* writeChange(tree, {
    id,
    kind: "save",
    request: "demo",
    grant: demoClientId,
    origin,
    item,
    upload: id,
  });
  yield* sql`update library_changes set at=${at},started_at=${at} where id=${id}`;
  yield* sql`update library_items set changed_at=${at},
      created_at=case when last_version=1 then ${at}::timestamptz else created_at end
    where id in (select item_id from library_versions where change_id=${id})`;
}, transaction);

const seedItem = Effect.fnUntraced(function* (demo: DemoLibraryItem) {
  const sql = yield* SqlClient.SqlClient;
  const { pinned = false, trashedHoursAgo, versions } = demo;

  yield* Effect.forEach(versions, (version, index) => seedVersion(demo, version, index + 1));
  yield* sql`update library_items set pinned=${pinned},
      trashed_at=${trashedHoursAgo === undefined ? null : yield* ago(trashedHoursAgo)}
    where id=${libraryItemId(demo)}`;
});

const seedArchive = Effect.fnUntraced(function* (demo: DemoLibraryItem) {
  const sql = yield* SqlClient.SqlClient;
  const { archived } = demo;

  if (archived !== undefined) {
    const item = libraryItemId(demo);
    yield* sql`update library_items set archived_at=${yield* ago(archived.hoursAgo)}
      where id=${item}`;
    yield* sql`insert into library_archives ${sql.insert({
      item_id: item,
      archived_by: demoClientId,
      reason: archived.reason,
      replaced_by: libraryItemId(archived.replacement),
    })}`;
  }
});

export const seedLibrary = claimLibrary.pipe(
  Effect.andThen(Effect.forEach(demoLibraryItems, seedItem, { discard: true })),
  Effect.andThen(Effect.forEach(demoLibraryItems, seedArchive, { discard: true })),
);
