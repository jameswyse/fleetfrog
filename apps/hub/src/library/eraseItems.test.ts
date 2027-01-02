import * as fs from "node:fs/promises";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubConfig } from "../hubConfig.ts";
import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { keepProjectFolder } from "./keepProjectFolder.ts";
import { removeErased } from "./libraryUpkeep.ts";
import {
  barn,
  newFolder,
  orchard,
  organize,
  owner,
  readList,
  readTree,
  save,
  saveItem,
  treeLibrary,
  undo,
} from "./testTree.ts";

const decodeRemovals = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ file: Schema.String, everything: Schema.Boolean })),
);

const waiting = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { libraryDirectory } = yield* HubConfig;

  const removals = yield* decodeRemovals(
    yield* sql`
    select item_id||'/'||folder||coalesce('/'||path,'') as file,path is null as everything
    from library_removals order by id`,
  );

  return yield* Effect.forEach(removals, ({ file, everything }) =>
    everything
      ? Effect.succeed("everything")
      : Effect.promise(() => fs.readFile(`${libraryDirectory}/items/${file}`, "utf8")),
  );
});

const decodeLocations = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ file: Schema.String }), Schema.Struct({ file: Schema.String })]),
);

const age = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
  yield* sql`update library_versions set trashed_at=trashed_at-interval '31 days'`;
});

test(
  "a file that an old save still lists keeps its bytes when it leaves the Trash",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const plans = yield* newFolder("Plans");

      const { files } = yield* save(
        { "a.txt": "Listed", "b.txt": "B" },
        { into: { folder: site } },
      );

      const loose = yield* save({ "c.txt": "Loose" }, { into: { folder: plans } });
      const [listed] = files;
      const [unlisted] = loose.files;
      assert(listed && unlisted);

      yield* organize({ _tag: "Trash", id: listed.id }, { _tag: "Trash", id: unlisted.id });
      yield* eraseExpired;
      assert.deepEqual(yield* waiting, []);
      yield* age;
      yield* eraseExpired;

      assert.deepEqual(yield* waiting, ["Loose"]);
      assert.deepEqual(yield* readList(site, 1), ["a.txt Listed", "b.txt B"]);

      yield* organize({
        _tag: "RestoreVersion",
        id: listed.id,
        version: 1,
        to: { folder: plans },
      });
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.txt v1", "Site/ v2", "Site/b.txt v1"]);

      yield* organize({ _tag: "Trash", id: site });
      yield* age;
      yield* eraseExpired;
      assert.deepEqual(yield* waiting, ["Loose", "B"]);
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.txt v1"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "deleting a file for good removes its bytes from old saves too and leaves its name there",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });

      const { files } = yield* save(
        { "a.txt": "Secret", "b.txt": "B" },
        { into: { folder: site } },
      );

      const [file] = files;
      assert(file);
      const early = eraseFromLibrary({ item: file.id, version: null });
      assert.match(yield* Effect.flip(early), { _tag: "LibraryItemMissing" });

      yield* organize({ _tag: "Trash", id: file.id });
      yield* early;
      assert.deepEqual(yield* waiting, ["Secret"]);
      assert.deepEqual(yield* readList(site, 1), ["a.txt gone", "b.txt B"]);
      yield* organize({ _tag: "Rename", id: site, name: "Main site" });
      assert.deepEqual(yield* readList(site), ["b.txt B"]);

      yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      assert.deepEqual(yield* readList(site), ["b.txt B"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a removal whose path leads out of its folder deletes nothing, and later removals still run",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { libraryDirectory } = yield* HubConfig;
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "A", "b.txt": "B" }, { into: { folder: plans } });
      const [, b] = files;
      assert(b);

      const [kept, erased] = yield* sql`select item_id||'/'||folder||'/'||path as file
        from library_stored_files order by path`.pipe(Effect.flatMap(decodeLocations));

      const beside = `${libraryDirectory}/beside.txt`;
      const nested = `${libraryDirectory}/items/${kept.file.replace("a.txt", "notes")}`;
      yield* Effect.promise(() => fs.writeFile(beside, "Beside"));
      yield* Effect.promise(() => fs.mkdir(nested));
      yield* Effect.promise(() => fs.writeFile(`${nested}/n.txt`, "Nested"));

      const contents = Effect.forEach(
        [
          beside,
          `${nested}/n.txt`,
          `${libraryDirectory}/items/${kept.file}`,
          `${libraryDirectory}/items/${erased.file}`,
        ],
        (file) => Effect.promise(() => fs.readFile(file, "utf8").catch(() => null)),
      );

      yield* sql`insert into library_removals(item_id,folder,path)
        select item_id,folder,unnest(array[
          '../../../beside.txt','../..','..','','./a.txt','a.txt/','notes/../a.txt','notes'
        ])
        from library_stored_files`;

      yield* organize({ _tag: "Trash", id: b.id });
      yield* eraseFromLibrary({ item: b.id, version: null });
      assert.deepEqual(yield* contents, ["Beside", "Nested", "A", "B"]);

      yield* removeErased;
      assert.deepEqual(yield* contents, ["Beside", "Nested", "A", null]);
      assert.deepEqual(yield* sql`select 1 from library_removals`, []);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a removal whose item or folder isn't one folder name deletes nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { libraryDirectory } = yield* HubConfig;
      const plans = yield* newFolder("Plans");
      yield* save({ "a.txt": "A" }, { into: { folder: plans } });

      const [{ file }] = yield* sql`select item_id||'/'||folder||'/'||path as file
        from library_stored_files`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ file: Schema.String })])),
        ),
      );

      const [item = "", folder = ""] = file.split("/");
      yield* Effect.promise(() => fs.mkdir(`${libraryDirectory}/beside`));
      yield* Effect.promise(() => fs.writeFile(`${libraryDirectory}/beside/b.txt`, "Beside"));

      const contents = Effect.forEach(
        [`${libraryDirectory}/beside/b.txt`, `${libraryDirectory}/items/${file}`],
        (stored) => Effect.promise(() => fs.readFile(stored, "utf8").catch(() => null)),
      );

      yield* sql`alter table library_stored_files
        alter column item_id type text,alter column folder type text`;
      yield* sql`alter table library_removals
        alter column item_id type text,alter column folder type text`;
      yield* sql`insert into library_removals(item_id,folder) values
        ('..','beside'),('..','..'),('.','.'),(${item},'.'),(${item},''),('',''),
        (${item},${`./${folder}`}),(${`./${item}`},${folder}),(${`../items/${item}`},${folder})`;

      yield* removeErased;
      assert.deepEqual(yield* contents, ["Beside", "A"]);
      assert.deepEqual(yield* sql`select 1 from library_removals`, []);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a restored version shares its bytes, so deleting one of them keeps the file",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "One" }, { into: { folder: plans } });
      const [file] = files;
      assert(file);
      const replaces = { id: file.id, version: 1 };
      yield* save({ "a.txt": "Two" }, { details: { "a.txt": { replaces } } });
      yield* organize({ _tag: "RestoreVersion", id: file.id, version: 1 });

      yield* organize({ _tag: "Trash", id: file.id, version: 1 });
      yield* eraseFromLibrary({ item: file.id, version: 1 });
      assert.deepEqual(yield* waiting, []);

      yield* organize({ _tag: "Trash", id: file.id, version: 2 });
      yield* eraseFromLibrary({ item: file.id, version: 2 });
      assert.deepEqual(yield* waiting, ["Two"]);
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.txt v3"]);

      yield* organize({ _tag: "Trash", id: file.id });
      yield* eraseFromLibrary({ item: file.id, version: null });
      assert.deepEqual(yield* waiting, ["Two", "One"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "an old save of a folder takes the file versions only it lists when it's deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { item } = yield* saveItem(
        { "a.txt": "A1", "b.txt": "B" },
        { _tag: "New", title: "Set", project: null },
      );

      const version = { _tag: "Version", item } as const;
      yield* saveItem({ "a.txt": "A2", "b.txt": "B" }, { ...version, expectedVersion: 1 });
      yield* saveItem({ "a.txt": "A3", "b.txt": "B" }, { ...version, expectedVersion: 2 });
      yield* organize({ _tag: "Trash", id: item, version: 2 });
      yield* age;
      yield* eraseExpired;
      assert.deepEqual(yield* waiting, ["A2"]);
      assert.deepEqual(yield* readList(item, 1), ["a.txt A1", "b.txt B"]);
      assert.deepEqual(yield* readList(item, 3), ["a.txt A3", "b.txt B"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "deleting a folder for good leaves what was already in the Trash or still listed elsewhere",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "A", "b.txt": "B" }, { into: { folder: plans } });
      const [a] = files;
      assert(a);
      yield* organize({ _tag: "Trash", id: a.id });
      yield* organize({ _tag: "Trash", id: plans });
      yield* eraseFromLibrary({ item: plans, version: null });
      assert.deepEqual(yield* waiting, ["B"]);
      yield* organize({ _tag: "Restore", id: a.id, to: { project: orchard } });
      assert.deepEqual(yield* readTree, ["Project/", "Project/a.txt v1"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a deleted project's folder stays as an ordinary folder with a free name",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* newFolder("Orchard");
      yield* save({ "a.txt": "A" }, { into: { project: orchard } });

      const { id } = yield* newFolder("Old", { in: { project: barn } }).pipe(
        Effect.map((folder) => ({ id: folder })),
      );

      yield* organize({ _tag: "Move", id, to: null });

      yield* keepProjectFolder(owner, orchard, "Orchard");
      yield* keepProjectFolder(owner, barn, "Barn");
      assert.deepEqual(yield* readTree, ["Old/", "Orchard/", "Orchard 2/", "Orchard 2/a.txt v1"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "putting a folder's newest save in the Trash shows the one before, and deleting it leaves nothing behind",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const { item } = yield* saveItem(
        { "a.txt": "A1", "sub/b.txt": "B" },
        { _tag: "New", title: "Set", project: null },
      );

      const version = { _tag: "Version", item } as const;
      yield* saveItem({ "a.txt": "Secret", "c.txt": "C" }, { ...version, expectedVersion: 1 });
      const newest = ["a.txt Secret", "c.txt C"];
      const before = ["a.txt A1", "sub/b.txt B"];

      const { change } = yield* organize({ _tag: "Trash", id: item, version: 2 });
      assert.deepEqual(yield* readList(item), before);

      const { change: undone } = yield* undo(change);
      assert.deepEqual(yield* readList(item), newest);
      yield* undo(undone);
      assert.deepEqual(yield* readList(item), before);
      yield* organize({ _tag: "Restore", id: item, version: 2 });
      assert.deepEqual(yield* readList(item), newest);

      for (const number of [2, 4, 6]) {
        yield* organize({ _tag: "Trash", id: item, version: number });
      }

      assert.deepEqual(yield* readList(item), before);
      assert.deepEqual(yield* waiting, []);

      for (const number of [2, 4, 6]) {
        yield* eraseFromLibrary({ item, version: number });
      }

      assert.deepEqual((yield* waiting).toSorted(), ["C", "Secret"]);
      assert.deepEqual(yield* readList(item), before);
      assert.deepEqual(yield* sql`select 1 from library_versions where body in ('C','Secret')`, []);

      yield* organize({ _tag: "Rename", id: item, name: "Renamed" });
      yield* save({ "d.txt": "D" }, { into: { folder: item } });
      assert.deepEqual(yield* readList(item), ["a.txt A1", "sub/b.txt B", "d.txt D"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "deleting an old save of a folder keeps the versions of a file that has moved out",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "One" }, { into: { folder: plans } });
      const [file] = files;
      assert(file);
      yield* save({ "b.txt": "B" }, { into: { folder: site } });
      yield* organize({ _tag: "Move", id: file.id, to: { folder: site } });
      yield* organize({ _tag: "Move", id: file.id, to: { folder: plans } });
      const replaces = { id: file.id, version: 1 };
      yield* save({ "a.txt": "Two" }, { details: { "a.txt": { replaces } } });

      yield* organize({ _tag: "Trash", id: site, version: 2 });
      yield* eraseFromLibrary({ item: site, version: 2 });
      assert.deepEqual(yield* waiting, []);
      assert.deepEqual(
        yield* sql`select number,body from library_versions where item_id=${file.id}
          and not released order by number`,
        [
          { number: 1, body: "One" },
          { number: 2, body: "Two" },
        ],
      );
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "deleting a folder's old saves leaves what a person put in the Trash or the folder left out since",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const into = { into: { folder: site } };
      const { files } = yield* save({ "a.txt": "A1", "b.txt": "B" }, into);
      const [a, b] = files;
      assert(a && b);

      for (const version of [1, 2]) {
        yield* save(
          { "a.txt": `A${version + 1}` },
          { details: { "a.txt": { replaces: { id: a.id, version } } } },
        );
      }

      const erase = Effect.fnUntraced(function* (version: number) {
        yield* organize({ _tag: "Trash", id: site, version });
        yield* eraseFromLibrary({ item: site, version });
      });

      yield* organize({ _tag: "Trash", id: a.id, version: 2 });
      yield* erase(2);

      assert.deepEqual(
        yield* sql`select number,body from library_versions
          where item_id=${a.id} and trashed_at is not null`,
        [{ number: 2, body: "A2" }],
      );

      yield* organize({ _tag: "Trash", id: b.id });
      yield* erase(1);
      yield* erase(3);
      yield* organize({ _tag: "Restore", id: b.id });
      assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt A3", "b.txt B"]);

      const { files: added } = yield* save({ "c.txt": "C" }, into);
      const [c] = added;
      assert(c);
      yield* organize({ _tag: "Trash", id: site, version: 6 });
      yield* organize({ _tag: "Restore", id: c.id });
      yield* saveItem(
        { "a.txt": "A3", "b.txt": "B" },
        { _tag: "Version", item: site, expectedVersion: 8 },
      );
      yield* erase(8);
      yield* eraseFromLibrary({ item: site, version: 6 });
      yield* organize({ _tag: "Restore", id: c.id });
      assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt A3", "b.txt B", "c.txt C"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "erasing and expiring a folder save keeps file versions saved separately before and after moving in",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const plans = yield* newFolder("Plans");

      const {
        files: [file],
      } = yield* save({ "a.txt": "Before" }, { into: { folder: plans } });

      assert(file);
      yield* organize({ _tag: "Move", id: file.id, to: { folder: site } });

      for (const [version, body] of [
        [1, "Inside"],
        [2, "Latest"],
      ] as const) {
        yield* save(
          { "a.txt": body },
          { details: { "a.txt": { replaces: { id: file.id, version } } } },
        );
      }

      yield* organize(
        { _tag: "Trash", id: site, version: 1 },
        { _tag: "Trash", id: site, version: 2 },
      );
      yield* eraseFromLibrary({ item: site, version: 1 });
      yield* age;
      yield* eraseExpired;
      assert.deepEqual(
        yield* sql`select body from library_versions where item_id=${file.id} and not released order by number`,
        [{ body: "Before" }, { body: "Inside" }, { body: "Latest" }],
      );
      assert.deepEqual(yield* waiting, []);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "erasing a folder save leaves a separately saved file in the Trash until its own expiry",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const plans = yield* newFolder("Plans");

      const {
        files: [file],
      } = yield* save({ "a.txt": "Before" }, { into: { folder: plans } });

      assert(file);
      yield* organize({ _tag: "Move", id: file.id, to: { folder: site } });
      yield* saveItem(
        { "other.txt": "Other" },
        { _tag: "Version", item: site, expectedVersion: 1 },
      );
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* waiting, []);
      yield* age;
      yield* eraseExpired;
      assert.deepEqual(yield* waiting, ["Before"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

for (const removal of ["erasure", "expiry"] as const) {
  test(
    `a file saved before Keep together survives ${removal} of the first folder version`,
    liveEffect(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const folder = yield* newFolder("Plans");

        const {
          files: [file],
        } = yield* save({ "a.txt": "Before" }, { into: { folder } });

        assert(file);

        yield* organize({ _tag: "SetFolder", id: folder, keepTogether: true });
        yield* save(
          { "a.txt": "After" },
          { details: { "a.txt": { replaces: { id: file.id, version: 1 } } } },
        );
        yield* organize({ _tag: "Trash", id: folder, version: 1 });

        if (removal === "erasure") {
          yield* eraseFromLibrary({ item: folder, version: 1 });
        } else {
          yield* age;
          yield* eraseExpired;
        }

        assert.deepEqual(
          yield* sql`select body from library_versions where item_id=${file.id} and not released order by number`,
          [{ body: "Before" }, { body: "After" }],
        );
        assert.deepEqual(yield* waiting, []);
      }).pipe(Effect.provide(treeLibrary)),
    ),
  );
}

test(
  "a file version made by a kept folder goes with the last snapshot that uses it",
  liveEffect(() =>
    Effect.gen(function* () {
      const folder = yield* newFolder("Plans", { keepTogether: true });
      yield* save({ "a.txt": "First" }, { into: { folder } });
      yield* save({ "b.txt": "Other" }, { into: { folder } });
      yield* save({ "a.txt": "Latest" }, { into: { folder, version: 2 } });

      for (const version of [1, 2]) {
        yield* organize({ _tag: "Trash", id: folder, version });
        yield* eraseFromLibrary({ item: folder, version });
        assert.deepEqual(yield* waiting, version === 1 ? [] : ["First"]);
      }
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "undoing the switch to an ordinary folder keeps files saved while it was ordinary",
  liveEffect(() =>
    Effect.gen(function* () {
      const folder = yield* newFolder("Plans", { keepTogether: true });
      const { change } = yield* organize({ _tag: "SetFolder", id: folder, keepTogether: false });
      yield* save({ "a.txt": "Before" }, { into: { folder } });
      yield* undo(change, { agreed: true });
      yield* save({ "a.txt": "After" }, { into: { folder, version: 1 } });

      yield* organize({ _tag: "Trash", id: folder, version: 1 });
      yield* eraseFromLibrary({ item: folder, version: 1 });
      assert.deepEqual(yield* waiting, []);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);
