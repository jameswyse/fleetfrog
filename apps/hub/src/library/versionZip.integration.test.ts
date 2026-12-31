import fs from "node:fs/promises";
import path from "node:path";
import { ZipBuffer } from "node:zlib";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { libraryFolderAddress } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { librarySetup } from "./testLibrary.ts";
import { zipFolder } from "./versionZip.ts";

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
        ["Pond lid v1/C:notes.txt", "0.4 mm"],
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
      yield* Effect.promise(() => fs.unlink(path.join(libraryDirectory, kept)));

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
