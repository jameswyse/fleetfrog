import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";
import { ZipBuffer } from "node:zlib";

import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { assert, test } from "ubqtest";

import {
  libraryFolderAddress,
  libraryFolderDownloadAddress,
  LibraryUnavailable,
} from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { librarySetup } from "./testLibrary.ts";
import { zipFiles, zipFolder } from "./versionZip.ts";

const unzipped = Effect.fnUntraced(function* (response: Response) {
  const zip = new ZipBuffer(yield* Effect.promise(() => response.arrayBuffer()));

  return yield* Effect.forEach(zip, ([name, entry]) =>
    Effect.promise(async () => [name, (await entry.content()).toString()] as const),
  );
});

const zipSetup = Effect.gen(function* () {
  const setup = yield* librarySetup;

  const zip = (
    { item, version }: { item: string; version: number },
    headers: Record<string, string> = { cookie: setup.owner },
  ) => setup.request(libraryFolderAddress(item, version), { headers });

  return { ...setup, zip };
});

test(
  "a version downloads as one zip with every file in a folder named after the item",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, zip } = yield* zipSetup;

      const { item } = yield* save(
        {
          "lid.stl": "solid lid",
          "photos/naïve 図.txt": "x".repeat(300_000),
          "empty.txt": "",
          "C:notes.txt": "0.4 mm",
        },
        { to: { _tag: "New", title: "..Pond: lid", project: null } },
      );

      yield* save(
        { "lid.stl": "solid new" },
        { to: { _tag: "Version", item, expectedVersion: 1 } },
      );

      const response = yield* zip({ item, version: 1 });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/zip");
      assert.equal(
        response.headers.get("content-disposition"),
        `attachment; filename="Pond lid v1.zip"; filename*=UTF-8''Pond%20lid%20v1.zip`,
      );

      assert.deepEqual(yield* unzipped(response), [
        ["Pond lid v1/lid.stl", "solid lid"],
        ["Pond lid v1/photos/naïve 図.txt", "x".repeat(300_000)],
        ["Pond lid v1/empty.txt", ""],
        ["Pond lid v1/C_notes.txt", "0.4 mm"],
      ]);

      assert.deepEqual(yield* unzipped(yield* zip({ item, version: 2 })), [
        ["Pond lid v2/lid.stl", "solid new"],
      ]);
    }),
  ),
);

test(
  "a zipped file carries the time its version was saved",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, zip, sql } = yield* zipSetup;
      const saved = yield* save({ "lid.stl": "solid lid" });
      yield* sql`update library_changes set at='2026-12-20T03:04:05.678Z'`;
      const response = yield* zip(saved);
      const archive = new ZipBuffer(yield* Effect.promise(() => response.arrayBuffer()));

      assert.deepEqual(
        Array.from(archive, ([, { modified }]) => modified.toISOString()),
        ["2026-12-20T03:04:05.000Z"],
      );
    }),
  ),
);

test(
  "a version downloads as a zip only for someone who can open it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, zip, project, grant, owner, signIn, dashboard } = yield* zipSetup;
      const saved = yield* save({ "lid.stl": "solid lid", "notes.md": "0.4 mm" });

      const statusFor = (headers: Record<string, string>) =>
        zip(saved, headers).pipe(Effect.map(({ status }) => status));

      const other = yield* signIn("stranger");
      const elsewhere = yield* grant(owner, "read", [project]);
      const token = elsewhere.env.FLEETFROG_TOKEN;

      assert.deepEqual(
        yield* Effect.all([
          statusFor({}),
          statusFor({ cookie: other }),
          statusFor({ authorization: `Bearer ${token}` }),
          statusFor({ cookie: owner }),
        ]),
        [401, 404, 404, 200],
      );

      assert.equal((yield* zip({ ...saved, version: 2 })).status, 404);
      yield* dashboard("EditLibraryItem", { item: saved.item, project });
      assert.equal(yield* statusFor({ authorization: `Bearer ${token}` }), 200);
      yield* dashboard("TrashFromLibrary", { item: saved.item, version: null });
      assert.equal(yield* statusFor({ authorization: `Bearer ${token}` }), 404);
    }),
  ),
);

test(
  "a version isn't zipped without all its files or with a Git folder, and a file lost part-way breaks the download",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, zip, sql, libraryDirectory } = yield* zipSetup;
      const saved = yield* save({ "lid.stl": "solid lid", "notes.md": "0.4 mm" });

      const stored = yield* Effect.promise(() => fs.readdir(libraryDirectory, { recursive: true }));

      const kept = stored.find((name) => name.endsWith("notes.md"));
      assert(kept !== undefined);
      yield* Effect.promise(() => fs.unlink(join(libraryDirectory, kept)));

      const broken = yield* zip(saved);

      const read = yield* Effect.promise(() =>
        broken.arrayBuffer().then(
          () => "whole",
          () => "broken",
        ),
      );

      assert.equal(read, "broken");

      yield* sql`update library_versions set missing=true where path='notes.md'`;
      assert.equal((yield* zip(saved)).status, 404);

      yield* sql`update library_versions set missing=false where path='notes.md'`;
      yield* sql`update library_folder_files set path='.git/config' where path='notes.md'`;
      assert.equal((yield* zip(saved)).status, 404);
    }),
  ),
);

for (const [title, folder] of [
  ["Pond case", "Pond case v3"],
  ["..\\..\\Start\u202emenu ", "Start menu v3"],
  ["📦 蓋/本体", "📦 蓋 本体 v3"],
  ["???", "Library item v3"],
  ["a".repeat(200), `${"a".repeat(60)} v3`],
] as const) {
  test(`a zip's folder has a name every computer accepts: ${JSON.stringify(title).slice(0, 30)}`, () => {
    assert.equal(zipFolder(title, 3), folder);
  });
}

test(
  "project and nested folder downloads use the newest files and respect current access and state",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, dashboard, project, create, sql, request, owner, grant, signIn } =
        yield* librarySetup;

      const outer = randomUUID();
      const inner = randomUUID();
      const empty = randomUUID();

      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [
          { _tag: "CreateFolder", id: outer, name: "Drawings", in: { project } },
          { _tag: "CreateFolder", id: inner, name: "Pond", in: { folder: outer } },
          { _tag: "CreateFolder", id: empty, name: "Empty", in: { folder: inner } },
        ],
      });

      const saveInPond = (contents: Record<string, string>, title: string) =>
        save(contents, { to: { _tag: "New", title, project, folder: "Drawings/Pond" } });

      const notes = yield* saveInPond({ "notes.md": "Old notes" }, "Notes");
      yield* save(
        { "notes.md": "New notes" },
        { to: { _tag: "Version", item: notes.item, expectedVersion: 1 } },
      );
      const kept = yield* saveInPond({ "lid.stl": "Old lid", "parts/base.stl": "Base" }, "Models");
      yield* save(
        { "lid.stl": "New lid", "parts/base.stl": "Base", "hidden.stl": "Hidden" },
        { to: { _tag: "Version", item: kept.item, expectedVersion: 1 } },
      );
      const archived = yield* saveInPond({ "old.txt": "Archived" }, "Archived");
      const trashed = yield* saveInPond({ "lost.txt": "Trashed" }, "Trashed");
      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [
          { _tag: "Archive", id: archived.item },
          { _tag: "Trash", id: trashed.item },
        ],
      });

      const elsewhere = randomUUID();
      yield* create(elsewhere);
      yield* save(
        { "private.txt": "Private" },
        { to: { _tag: "New", title: "Private", project: elsewhere } },
      );

      const projectEntry = (yield* dashboard("LibraryFolder", {
        in: { project },
        sort: { by: "name", descending: false },
      })).folder;

      assert(projectEntry);

      const hidden = yield* sql`update library_items
        set parent_id=(select id from library_items where project_id=${elsewhere} and parent_id is null)
        where id in (select file_id from library_folder_files where path='hidden.stl') returning id`;

      yield* sql`update library_versions set missing=true where path='hidden.stl'`;
      assert.equal(hidden.length, 1);

      const limited = yield* grant(owner, "read", [project]);
      const token = { authorization: `Bearer ${limited.env.FLEETFROG_TOKEN}` };

      const zip = (id: string, headers: RequestInit["headers"] = { cookie: owner }) =>
        request(libraryFolderDownloadAddress(id), { headers });

      const expected = [
        ["Models/lid.stl", "New lid"],
        ["Models/parts/base.stl", "Base"],
        ["Notes.md", "New notes"],
      ] as const;

      const response = yield* zip(projectEntry.id, token);
      assert.match(response.headers.get("content-disposition") ?? "", /filename="Orchard\.zip"/u);
      assert.deepEqual(
        yield* unzipped(response),
        expected.map(([name, value]) => [`Orchard/Drawings/Pond/${name}`, value]),
      );
      assert.deepEqual(
        yield* unzipped(yield* zip(inner, token)),
        expected.map(([name, value]) => [`Pond/${name}`, value]),
      );
      assert.deepEqual(yield* unzipped(yield* zip(kept.item, token)), [
        ["Models/lid.stl", "New lid"],
        ["Models/parts/base.stl", "Base"],
      ]);

      const { entries } = yield* dashboard("LibraryFolder", {
        in: { folder: kept.item },
        sort: { by: "name", descending: false },
      });

      const parts = entries.find(({ name }) => name === "parts");
      assert(parts);
      assert.deepEqual(yield* unzipped(yield* zip(parts.id, token)), [["parts/base.stl", "Base"]]);
      const ownerFailure = yield* zip(kept.item);
      assert.equal(ownerFailure.status, 404);
      assert.match(yield* Effect.promise(() => ownerFailure.text()), /hidden\.stl/u);
      assert.equal((yield* zip(inner, {})).status, 401);
      assert.equal((yield* zip(inner, { cookie: yield* signIn("stranger") })).status, 404);
      assert.equal((yield* zip(empty, token)).status, 404);
      assert.equal((yield* zip(notes.item, token)).status, 404);

      yield* sql`update library_folder_files set file_version_id=null where path='lid.stl'`;

      const lostVersion = yield* zip(kept.item, token);
      assert.equal(lostVersion.status, 404);
      assert.match(yield* Effect.promise(() => lostVersion.text()), /lid\.stl/u);

      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [{ _tag: "Move", id: outer, to: { project: elsewhere } }],
      });
      assert.equal((yield* zip(inner, token)).status, 404);
    }),
  ),
);

test(
  "folder ZIPs keep colliding names and report a visible missing file before streaming",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, dashboard, owner, request, sql } = yield* librarySetup;

      const saved = yield* save(
        {
          "CON.txt": "Reserved",
          "Photo./a.jpg": "First photo",
          "photo /b.jpg": "Second photo",
          "C:notes.txt": "First notes",
          "c_notes.txt": "Second notes",
          "ς.txt": "Final sigma",
          "σ.txt": "Sigma",
        },
        { to: { _tag: "New", title: "LPT1.data", project: null } },
      );

      const zip = () =>
        request(libraryFolderDownloadAddress(saved.item), { headers: { cookie: owner } });

      const response = yield* zip();
      assert.match(
        response.headers.get("content-disposition") ?? "",
        /filename="_LPT1\.data\.zip"/u,
      );
      const files = yield* unzipped(response);
      assert.deepEqual(files, [
        ["_LPT1.data/C_notes.txt", "First notes"],
        ["_LPT1.data/_CON.txt", "Reserved"],
        ["_LPT1.data/Photo/a.jpg", "First photo"],
        ["_LPT1.data/c_notes 2.txt", "Second notes"],
        ["_LPT1.data/photo 2/b.jpg", "Second photo"],
        ["_LPT1.data/ς.txt", "Final sigma"],
        ["_LPT1.data/σ 2.txt", "Sigma"],
      ]);

      yield* sql`update library_versions set missing=true where path='CON.txt'`;
      const failed = yield* zip();
      assert.equal(failed.status, 404);
      assert.match(yield* Effect.promise(() => failed.text()), /CON\.txt/u);

      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [{ _tag: "Archive", id: saved.item }],
      });
      assert.equal((yield* zip()).status, 404);
    }),
  ),
);

const streamingZip = {
  folder: "Folder",
  files: ["first.txt", "second.txt"].map((path) => ({
    path,
    size: 100,
    sha256: "",
    savedAt: new Date("2026-12-31T00:00:00Z"),
    segments: [path],
    copies: [{ item: "item", folder: "storage", path }],
  })),
};

const zipStorage = (read: LibraryStorage["Service"]["read"]) =>
  Layer.merge(Layer.mock(LibraryStorage, { read }), TestDatabase);

test(
  "a streaming ZIP fails if a file read fails after returning bytes",
  liveEffect(() =>
    Effect.gen(function* () {
      const body = Stream.make(Buffer.from("partial")).pipe(
        Stream.concat(Stream.fail(new LibraryUnavailable({ reason: "Unreadable" }))),
      );

      const stream = yield* zipFiles(streamingZip).pipe(
        Effect.provide(zipStorage(() => Effect.succeed(body))),
      );

      const error = yield* Stream.runDrain(stream).pipe(Effect.flip);
      assert.equal(error.reason, "Unreadable");
    }),
  ),
);

test(
  "cancelling a streaming ZIP interrupts the current read without opening another file",
  liveEffect(() =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const opened: string[] = [];

      const storage = zipStorage(({ path }) =>
        Effect.gen(function* () {
          opened.push(path);
          yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));

          return Stream.make(Buffer.from("partial")).pipe(
            Stream.concat(
              Stream.fromEffect(Deferred.succeed(reading, undefined)).pipe(
                Stream.flatMap(() => Stream.never),
              ),
            ),
          );
        }),
      );

      const stream = yield* zipFiles(streamingZip).pipe(Effect.provide(storage));
      const download = yield* Stream.runDrain(stream).pipe(Effect.forkScoped);
      yield* Deferred.await(reading);
      yield* Fiber.interrupt(download);
      yield* Deferred.await(closed);
      assert.deepEqual(opened, ["first.txt"]);
    }),
  ),
);
