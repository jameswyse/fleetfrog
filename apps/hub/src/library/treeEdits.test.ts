import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { keepProjectFolder } from "./keepProjectFolder.ts";
import { openFromLibrary } from "./openEntry.ts";
import { organizeLibrary } from "./organizeLibrary.ts";
import {
  barn,
  newFolder,
  orchard,
  organize,
  owner,
  readList,
  readTree,
  refusalOf,
  save,
  saveItem,
  treeLibrary,
  undo,
} from "./testTree.ts";

import type { Statement } from "effect/sql";

import type { OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

const everything = Effect.all([
  organize({ _tag: "Pin", id: "", pinned: true }),
  save({}),
  eraseFromLibrary({ item: "", version: null }),
]);

const inLibrary = <E>(check: Effect.Effect<void, E, Effect.Services<typeof everything>>) =>
  liveEffect(() => check.pipe(Effect.provide(treeLibrary)));

const inTrash = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select name from library_items
    where trashed_at is not null order by name collate "C"`;

  return found.map(({ name }) => name);
});

const keptIn = (folder: string) => ({ into: { folder } });

const update = (path: string, content: string, id: string, version: number) =>
  save({ [path]: content }, { details: { [path]: { replaces: { id, version } } } });

const age = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
  yield* sql`update library_versions set trashed_at=trashed_at-interval '31 days'`;
});

const contentsOf = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;

  const versions = yield* sql`select body from library_versions
    where item_id=${id} and trashed_at is null and not released order by number`;

  return versions.map(({ body }) => String(body));
});

const changedSince = { _tag: "ChangedSince" } as const;

const sweep = Effect.gen(function* () {
  const unrelated = yield* newFolder(`Sweep ${randomUUID()}`);
  yield* organize({ _tag: "Trash", id: unrelated });
  yield* eraseFromLibrary({ item: unrelated, version: null });
});

const placeOf = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [found] = yield* sql`select parent_id as parent from library_items where id=${id}`;

  return found?.parent;
});

const decodeId = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ id: Schema.String })]));

const idOf = Effect.fnUntraced(function* (chosen: Statement.Fragment) {
  const sql = yield* SqlClient.SqlClient;

  const [{ id }] = yield* sql`select id from library_items where ${chosen}`.pipe(
    Effect.flatMap(decodeId),
  );

  return id;
});

test(
  "deleting a folder's version for good never takes the last contents of an archived or restored file",
  inLibrary(
    Effect.gen(function* () {
      for (const hide of ["Archive", "Trash"] as const) {
        const site = yield* newFolder(hide, { keepTogether: true });
        const { files } = yield* save({ "a.txt": "A", "b.txt": "B" }, keptIn(site));
        const [file] = files;
        assert(file);
        const { id } = file;
        yield* organize({ _tag: hide, id });
        yield* organize({ _tag: "Trash", id: site, version: 1 });

        if (hide === "Archive") {
          yield* eraseFromLibrary({ item: site, version: 1 });
          yield* organize({ _tag: "Unarchive", id });
        } else {
          yield* organize({ _tag: "Restore", id });
          yield* age;
          yield* eraseExpired;
        }

        assert.deepEqual(yield* contentsOf(id), ["A"]);
        assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt A", "b.txt B"]);
      }
    }),
  ),
);

test(
  "restoring a folder's newest version brings back exactly what it listed",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1" }, keptIn(site));
      const [file] = files;
      assert(file);
      const { id } = file;
      yield* update("a.txt", "A2", id, 1);
      yield* organize({ _tag: "Trash", id, version: 2 });
      assert.deepEqual(yield* readList(site), ["a.txt A1"]);

      yield* organize({ _tag: "Trash", id: site, version: 3 });
      assert.deepEqual(yield* readList(site), ["a.txt A2"]);
      yield* organize({ _tag: "Restore", id: site, version: 3 });
      assert.deepEqual(yield* readList(site), ["a.txt A1"]);

      yield* save({ "b.txt": "B" }, keptIn(site));
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* organize({ _tag: "Restore", id: site, version: 1 });
      assert.deepEqual(yield* readList(site), ["a.txt A1", "b.txt B"]);
    }),
  ),
);

test(
  "undo is refused when it would drop what was saved since, or can't tell what a file held",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1" }, keptIn(site));
      const [a] = files;
      assert(a);
      const second = yield* save({ "b.txt": "B" }, keptIn(site));
      const [b] = second.files;
      assert(b);
      yield* organize({ _tag: "Trash", id: site, version: 2 });
      const { change } = yield* organize({ _tag: "Restore", id: site, version: 2 });
      yield* update("b.txt", "New", b.id, 1);

      assert.deepEqual(yield* refusalOf(undo(change)), {
        _tag: "ChangedSince",
        entries: [{ id: b.id, name: "b.txt" }],
      });
      assert.deepEqual(yield* readList(site), ["a.txt A1", "b.txt New"]);

      yield* update("a.txt", "A2", a.id, 1);
      yield* update("a.txt", "A3", a.id, 2);
      const restored = yield* organize({ _tag: "RestoreVersion", id: a.id, version: 1 });
      yield* organize({ _tag: "Trash", id: a.id, version: 3 });

      assert.deepEqual(yield* refusalOf(undo(restored.change)), {
        _tag: "ChangedSince",
        entries: [{ id: a.id, name: "a.txt" }],
      });
      yield* organize({ _tag: "Restore", id: a.id, version: 3 });
      assert.match(yield* refusalOf(undo(restored.change)), changedSince);

      const again = yield* organize({ _tag: "RestoreVersion", id: a.id, version: 2 });
      yield* undo(again.change);
      assert.deepEqual((yield* contentsOf(a.id)).at(-1), "A1");
    }),
  ),
);

test(
  "a folder's version brings back a copy of a file that has moved to another project, and leaves that file alone",
  inLibrary(
    Effect.gen(function* () {
      const bringBack = {
        restore: (item: string) => organize({ _tag: "RestoreVersion", id: item, version: 1 }),
        trash: (item: string) => organize({ _tag: "Trash", id: item, version: 2 }),
      };

      for (const [name, bring] of Object.entries(bringBack)) {
        for (const state of ["Current", "Trash", "Archive", "Released"] as const) {
          const site = yield* newFolder(`${name} ${state}`, {
            in: { project: orchard },
            keepTogether: true,
          });

          const { files } = yield* save({ "a.txt": "Public", "b.txt": "B" }, keptIn(site));
          const [file] = files;
          assert(file);
          const { id } = file;

          const hidden = yield* newFolder(`${name} ${state}`, {
            in: { project: barn },
            keepTogether: true,
          });

          yield* organize({ _tag: "Move", id, to: { folder: hidden } });
          yield* update("a.txt", "Private", id, 1);

          if (state === "Released") {
            yield* save({ "c.txt": "C" }, keptIn(hidden));
            yield* saveItem(
              { "c.txt": "C" },
              { _tag: "Version", item: hidden, expectedVersion: 3 },
            );
            yield* age;
            yield* eraseExpired;
          } else if (state !== "Current") {
            yield* organize({ _tag: state, id });
          }

          const place = yield* placeOf(id);
          const listed = yield* readList(hidden);
          const { change } = yield* bring(site);
          assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt Public", "b.txt B"]);
          assert.deepEqual(yield* placeOf(id), place);
          assert.deepEqual(yield* contentsOf(id), ["Public", "Private"]);
          assert.deepEqual(yield* readList(hidden), listed);

          yield* undo(change);
          assert.deepEqual(yield* readList(site), ["b.txt B"]);
          assert.deepEqual(yield* placeOf(id), place);
        }
      }
    }),
  ),
);

test(
  "a file with a newer version doesn't go back to another project when a move is undone",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const beds = yield* newFolder("Beds", { in: { folder: plans } });
      const { files } = yield* save({ "a.txt": "Public" }, keptIn(beds));
      const [file] = files;
      assert(file);
      const { id } = file;

      const nearby = yield* organize({ _tag: "Move", id, to: { folder: plans } });
      yield* update("a.txt", "Draft", id, 1);
      yield* undo(nearby.change);
      assert.deepEqual(yield* placeOf(id), beds);

      const moves = [
        { moved: id, version: 2 },
        { moved: beds, version: 3 },
      ];

      for (const { moved, version } of moves) {
        const to = { project: barn };
        const { change } = yield* organize({ _tag: "Move", id: moved, to });
        yield* update("a.txt", "Private", id, version);
        assert.match(yield* refusalOf(undo(change)), {
          _tag: "InAnotherProject",
          entries: [{ id: moved, project: "Orchard" }],
        });

        if (moved === id) {
          yield* organize({ _tag: "Move", id, to: { folder: beds } });
        }
      }
    }),
  ),
);

test(
  "moving something to another project says which clients can now open it",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [both, there] = ["both", "there"].map((name) => ({ name, id: crypto.randomUUID() }));
      assert(both && there);
      yield* sql`insert into project_grants(owner,id,access,label,project_ids) values
        (${owner},${both.id},'read','Both',${[orchard, barn].toSorted()}::text[]),
        (${owner},${there.id},'read','Barn only',${[barn]}::text[])`;
      const { files } = yield* save({ "a.txt": "A" }, { into: { project: orchard } });
      const [file] = files;
      assert(file);

      const { results } = yield* organize({ _tag: "Move", id: file.id, to: { project: barn } });
      assert.deepEqual(
        results.map(({ newReaders }) => newReaders),
        [[{ client: there.id, label: "Barn only" }]],
      );
      const renamed = yield* organize({ _tag: "Rename", id: file.id, name: "b.txt" });
      assert.equal(renamed.results[0]?.newReaders, undefined);
    }),
  ),
);

test(
  "previewing a return from the Trash or archive to another project names the same clients as a move",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const there = randomUUID();
      yield* sql`insert into project_grants(owner,id,access,label,project_ids) values
        (${owner},${randomUUID()},'read','Both',${[orchard, barn].toSorted()}::text[]),
        (${owner},${randomUUID()},'read','Barn only',${[barn]}::text[]),
        (${owner},${there},'read','Orchard only',${[orchard]}::text[])`;

      const plans = yield* newFolder("Plans", { in: { project: barn } });
      const { files } = yield* save({ "a.txt": "A" }, { into: { project: barn } });
      const [file] = files;
      assert(file);
      const to = { project: orchard };

      const preview = (step: OrganizeStep) =>
        organizeLibrary({ change: randomUUID(), steps: [step], agreed: true, preview: true }).pipe(
          Effect.map(({ results }) => results.map(({ newReaders }) => newReaders)),
        );

      for (const id of [file.id, plans]) {
        const before = yield* placeOf(id);
        const readers = yield* preview({ _tag: "Move", id, to });
        assert.deepEqual(readers, [[{ client: there, label: "Orchard only" }]]);

        yield* organize({ _tag: "Trash", id });
        assert.deepEqual(yield* preview({ _tag: "Restore", id, to }), readers);
        yield* organize({ _tag: "Restore", id });

        yield* organize({ _tag: "Archive", id });
        assert.deepEqual(yield* preview({ _tag: "Unarchive", id, to }), readers);
        yield* organize({ _tag: "Trash", id });
        assert.deepEqual(yield* preview({ _tag: "Restore", id, to }), readers);

        const now = sql`select f.project_id as project,i.trashed_at is not null as trashed,
            i.archived_at is not null as archived
          from library_items i join library_items f on f.id=i.parent_id where i.id=${id}`;

        yield* organize({ _tag: "Restore", id });
        assert.equal(yield* placeOf(id), before);
        assert.deepEqual(yield* now, [{ project: barn, trashed: false, archived: true }]);

        yield* organize({ _tag: "Trash", id });
        yield* organize({ _tag: "Restore", id, to });
        assert.deepEqual(yield* now, [{ project: orchard, trashed: false, archived: false }]);
      }
    }),
  ),
);

test(
  "undoing a restore, or undoing that, makes the folders it removed again",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "a.txt": "A" }, keptIn(site));
      yield* save({ "css/print/b.css": "B" }, keptIn(site));
      const before = ["a.txt A", "css/print/b.css B"];
      let { change } = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });

      for (const listed of [before, ["a.txt A"], before]) {
        change = (yield* undo(change)).change;
        assert.deepEqual(yield* readList(site), listed);
      }
    }),
  ),
);

test(
  "a folder that someone commented on isn't removed when it's empty",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const comment = (id: string) =>
        sql`insert into library_comments(id,item_id,text) values (${randomUUID()},${id},'Keep')`;

      const made = randomUUID();

      const { change } = yield* organize({
        _tag: "CreateFolder",
        id: made,
        name: "Tools",
        in: null,
      });

      yield* comment(made);
      assert.match(yield* refusalOf(undo(change)), changedSince);

      const { item } = yield* saveItem(
        { "a.txt": "A", "sub/b.txt": "B", "plain/c.txt": "C" },
        { _tag: "New", title: "Set", project: null },
      );

      const sub = yield* idOf(sql`name='sub'`);
      yield* comment(sub);
      yield* saveItem({ "a.txt": "A2" }, { _tag: "Version", item, expectedVersion: 1 });

      const folders = yield* sql`select name from library_items
        where is_folder and parent_id=${item}`;

      assert.deepEqual(folders, [{ name: "sub" }]);

      const inBarn = yield* newFolder("Old", { in: { project: barn } });
      yield* organize({ _tag: "Move", id: inBarn, to: null });
      const project = yield* idOf(sql`project_id=${barn}`);
      yield* comment(project);
      yield* keepProjectFolder(owner, barn, "Barn");

      const kept = yield* sql`select item_id as id from library_comments order by written_at`;
      assert.deepEqual(kept, [{ id: made }, { id: sub }, { id: project }]);
    }),
  ),
);

test(
  "undoing a batch that moved a file and then its old folder to another project is refused",
  inLibrary(
    Effect.gen(function* () {
      const folder = yield* newFolder("Plans", { in: { project: orchard } });
      const { files } = yield* save({ "a.txt": "Shared" }, keptIn(folder));
      const [file] = files;
      assert(file);

      const { change } = yield* organize(
        { _tag: "Move", id: file.id, to: { project: barn } },
        { _tag: "Move", id: folder, to: { project: barn } },
      );

      yield* update("a.txt", "Private", file.id, 1);
      assert.match(yield* refusalOf(undo(change)), {
        _tag: "InAnotherProject",
        entries: [
          { id: file.id, name: "a.txt" },
          { id: folder, name: "Plans" },
        ],
      });
    }),
  ),
);

test(
  "undoing a new folder is refused once it has versions of its own",
  inLibrary(
    Effect.gen(function* () {
      const id = randomUUID();

      const { change } = yield* organize({
        _tag: "CreateFolder",
        id,
        name: "Set",
        in: null,
        keepTogether: true,
      });

      const { files } = yield* save({ "a.txt": "Only copy", "b.txt": "B" }, keptIn(id));
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: id, expectedVersion: 1 });
      const b = files.find(({ name }) => name === "b.txt");
      assert(b);
      yield* organize({ _tag: "Move", id: b.id, to: { project: barn } });
      assert.match(yield* refusalOf(undo(change)), changedSince);
      yield* sweep;
      assert.deepEqual(yield* readList(id, 1), ["a.txt Only copy", "b.txt B"]);
    }),
  ),
);

test(
  "a folder's list has the new names when things are renamed as the folder is restored",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const parts = yield* newFolder("Parts", { in: { folder: site } });
      const { files } = yield* save({ "a.txt": "A", "Parts/b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);

      yield* organize(
        { _tag: "RestoreVersion", id: site, version: 1 },
        { _tag: "Rename", id: a.id, name: "c.txt" },
        { _tag: "Rename", id: parts, name: "Beds" },
      );

      assert.deepEqual((yield* readList(site)).toSorted(), ["Beds/b.txt B", "c.txt A"]);
    }),
  ),
);

test(
  "restoring a folder never removes a folder inside it that has versions of its own",
  inLibrary(
    Effect.gen(function* () {
      const outer = yield* newFolder("Outer", { keepTogether: true });
      yield* save({ "c.txt": "C" }, keptIn(outer));
      yield* organize({ _tag: "SetFolder", id: outer, keepTogether: false });
      const inner = yield* newFolder("Inner", { in: { folder: outer }, keepTogether: true });
      yield* save({ "a.txt": "Historical", "b.txt": "B" }, keptIn(inner));
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: inner, expectedVersion: 1 });

      yield* organize(
        { _tag: "SetFolder", id: inner, keepTogether: false },
        { _tag: "SetFolder", id: outer, keepTogether: true },
      );

      const { change } = yield* organize({ _tag: "RestoreVersion", id: outer, version: 1 });
      yield* sweep;
      assert.deepEqual(yield* readList(inner, 1), ["a.txt Historical", "b.txt B"]);
      yield* undo(change);
      yield* sweep;
      assert.deepEqual(yield* readList(inner, 1), ["a.txt Historical", "b.txt B"]);
    }),
  ),
);

test(
  "a 1.6 save that leaves out a folder keeps that folder's versions and puts its files in the Trash",
  inLibrary(
    Effect.gen(function* () {
      const wiki = yield* newFolder("Wiki");

      const { folder, files } = yield* save(
        { "a.css": "One", "index.html": "Home" },
        { into: { create: { name: "Site", in: { folder: wiki } } }, keepTogether: true },
      );

      const [css] = files;
      assert(folder && css);
      yield* save({ "a.css": "Two" }, { into: { folder: folder.id, version: 1 } });
      yield* organize({ _tag: "SetFolder", id: folder.id, keepTogether: false });
      yield* organize({ _tag: "SetFolder", id: wiki, keepTogether: true });

      yield* saveItem({ "readme.md": "Wiki" }, { _tag: "Version", item: wiki, expectedVersion: 1 });

      yield* sweep;
      assert.deepEqual(yield* readList(folder.id, 1), ["a.css One", "index.html Home"]);
      assert.deepEqual(yield* contentsOf(css.id), ["One", "Two"]);
      assert.deepEqual(yield* inTrash, ["a.css", "index.html"]);

      yield* organize({ _tag: "Restore", id: css.id });
      assert.deepEqual(yield* contentsOf(css.id), ["One", "Two"]);
    }),
  ),
);

test(
  "a file left out of a 1.6 save keeps versions no folder listed until it leaves the Trash",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site");
      const { files } = yield* save({ "a.txt": "One", "b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "Two", a.id, 1);
      yield* organize({ _tag: "SetFolder", id: site, keepTogether: true });
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 1 });
      yield* sweep;
      assert.deepEqual(yield* contentsOf(a.id), ["One", "Two"]);

      yield* age;
      yield* eraseExpired;
      const sql = yield* SqlClient.SqlClient;

      assert.deepEqual(yield* sql`select body from library_versions where item_id=${a.id}`, [
        { body: "Two" },
      ]);

      assert.deepEqual(yield* readList(site, 1), ["a.txt Two", "b.txt B"]);
    }),
  ),
);

test(
  "deleting a folder's version for good leaves a file that went to the Trash on its own",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "a.txt": "A" }, keptIn(site));
      const { files } = yield* save({ "b.txt": "B" }, keptIn(site));
      const [b] = files;
      assert(b);
      yield* organize({ _tag: "Trash", id: b.id });
      yield* organize({ _tag: "Trash", id: site, version: 2 });
      yield* eraseFromLibrary({ item: site, version: 2 });
      assert.deepEqual(yield* contentsOf(b.id), ["B"]);
      yield* organize({ _tag: "Restore", id: b.id });
      assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt A", "b.txt B"]);
    }),
  ),
);

test(
  "deleting a folder's version for good takes files a later save left out, unless their 30 days started after it",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "a.txt": "A" }, keptIn(site));
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 1 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);

      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* inTrash, []);
      assert.deepEqual(yield* readList(site, 2), ["b.txt B"]);

      yield* save({ "c.txt": "C" }, keptIn(site));
      yield* organize({ _tag: "Trash", id: site, version: 2 });
      yield* saveItem({ "c.txt": "C2" }, { _tag: "Version", item: site, expectedVersion: 3 });
      assert.deepEqual(yield* inTrash, ["b.txt"]);
      yield* eraseFromLibrary({ item: site, version: 2 });
      assert.deepEqual(yield* inTrash, ["b.txt"]);
    }),
  ),
);

test(
  "deleting a folder's version for good leaves a file in the Trash that someone commented on",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A", "c.txt": "C" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* sql`insert into library_comments(id,item_id,text)
        values (${randomUUID()},${a.id},'Keep this one')`;

      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 1 });
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);
      assert.deepEqual(yield* contentsOf(a.id), ["A"]);
    }),
  ),
);

test(
  "deleting a folder's version for good leaves a file that was put in the Trash in the same change",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "b.txt": "B" }, keptIn(site));
      const { files } = yield* save({ "a.txt": "A" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* organize({ _tag: "Trash", id: a.id }, { _tag: "Trash", id: site, version: 2 });
      yield* eraseFromLibrary({ item: site, version: 2 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);
      assert.deepEqual(yield* contentsOf(a.id), ["A"]);
    }),
  ),
);

test(
  "deleting a folder's version for good leaves a file with a version that was put in the Trash on its own",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1", "b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* organize({ _tag: "Trash", id: a.id, version: 1 });
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 2 });
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });

      const kept = yield* sql`select body from library_versions where item_id=${a.id}
        order by number`;

      assert.deepEqual(kept, [{ body: "A1" }, { body: "A2" }]);
      assert.deepEqual(yield* inTrash, ["a.txt"]);
    }),
  ),
);

test(
  "a folder's version leaving the Trash takes nothing from a file that went there after it",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* sql`update library_versions set trashed_at=trashed_at-interval '31 days'
        where item_id=${site}`;
      yield* organize({ _tag: "Trash", id: a.id });
      yield* eraseExpired;
      yield* organize({ _tag: "Restore", id: a.id });
      assert.deepEqual(yield* contentsOf(a.id), ["A1", "A2"]);
    }),
  ),
);

test(
  "deleting a folder's version for good leaves a file that another folder's save left out",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const wiki = yield* newFolder("Wiki", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A", "s.txt": "S" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* organize({ _tag: "Move", id: a.id, to: { folder: wiki } });
      yield* saveItem({ "w.txt": "W" }, { _tag: "Version", item: wiki, expectedVersion: 1 });
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);
      yield* organize({ _tag: "Restore", id: a.id });
      assert.deepEqual(yield* contentsOf(a.id), ["A"]);
    }),
  ),
);

test(
  "a left-out file loses the version made by the folder but keeps its own save until expiry",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1", "b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 2 });
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* contentsOf(a.id), ["A2"]);
      assert.deepEqual(yield* inTrash, ["a.txt"]);

      yield* organize({ _tag: "Trash", id: site, version: 2 });
      yield* eraseFromLibrary({ item: site, version: 2 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);
      assert.deepEqual(yield* contentsOf(a.id), ["A2"]);
      yield* age;
      yield* eraseExpired;
      assert.deepEqual(yield* inTrash, []);
      assert.deepEqual(yield* contentsOf(a.id), []);
    }),
  ),
);

test(
  "a left-out file that someone brings back and throws away again is theirs, with 30 days of its own",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A", "b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* saveItem({ "b.txt": "B" }, { _tag: "Version", item: site, expectedVersion: 1 });
      yield* sql`update library_items set trashed_at=trashed_at-interval '29 days'
        where id=${a.id}`;
      yield* organize({ _tag: "Restore", id: a.id }, { _tag: "Trash", id: a.id });
      assert.deepEqual(
        yield* sql`select trashed_at>now()-interval '1 day' as fresh from library_items
          where id=${a.id}`,
        [{ fresh: true }],
      );
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* inTrash, ["a.txt"]);
    }),
  ),
);

test(
  "undoing the return of a file that had left the Trash puts it back there with its new versions",
  inLibrary(
    Effect.gen(function* () {
      const plain = yield* newFolder("Plain");
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1", "b.txt": "B" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* organize({ _tag: "Trash", id: a.id });
      yield* age;
      yield* eraseExpired;

      const { change } = yield* organize({
        _tag: "RestoreVersion",
        id: a.id,
        version: 1,
        to: { folder: plain },
      });

      yield* undo(change);
      yield* sweep;
      assert.deepEqual(yield* inTrash, ["a.txt"]);
      assert.deepEqual(yield* contentsOf(a.id), ["A1", "A2", "A1"]);
      yield* organize({ _tag: "Restore", id: a.id });
      assert.deepEqual(yield* readTree, ["Plain/", "Plain/a.txt v3", "Site/ v3", "Site/b.txt v1"]);
    }),
  ),
);

test(
  "undoing a new folder that already lists files puts it in the Trash with its version",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "A" }, keptIn(plans));
      const [a] = files;
      assert(a);
      const id = randomUUID();

      const { change } = yield* organize(
        { _tag: "CreateFolder", id, name: "Site", in: { folder: plans }, keepTogether: true },
        { _tag: "Move", id: a.id, to: { folder: id } },
      );

      const undone = yield* undo(change);
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.txt v1"]);
      assert.deepEqual(yield* readList(id, 1), ["a.txt A"]);
      assert.deepEqual(yield* inTrash, ["Site"]);

      yield* undo(undone.change, { agreed: true });
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/Site/ v3", "Plans/Site/a.txt v1"]);
    }),
  ),
);

test(
  "undoing a folder's return from the Trash is refused once a file in it has a newer version",
  inLibrary(
    Effect.gen(function* () {
      const folder = yield* newFolder("Plans");
      const { files } = yield* save({ "a.txt": "A" }, keptIn(folder));
      const [file] = files;
      assert(file);
      yield* organize({ _tag: "Trash", id: folder });
      const { change } = yield* organize({ _tag: "Restore", id: folder });
      yield* update("a.txt", "Later", file.id, 1);
      assert.match(yield* refusalOf(undo(change)), {
        _tag: "ChangedSince",
        entries: [{ id: file.id }],
      });
    }),
  ),
);

test(
  "undoing a restore brings back what a file showed before it, past versions in the Trash",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "one" }, keptIn(site));
      const [file] = files;
      assert(file);
      yield* update("a.txt", "two", file.id, 1);
      yield* update("a.txt", "three", file.id, 2);
      yield* organize({ _tag: "Trash", id: file.id, version: 3 });
      assert.deepEqual(yield* readList(site), ["a.txt two"]);

      const { change } = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      yield* undo(change);
      assert.deepEqual(yield* readList(site), ["a.txt two"]);

      const again = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      yield* organize({ _tag: "Restore", id: file.id, version: 3 });
      assert.match(yield* refusalOf(undo(again.change)), changedSince);
      assert.deepEqual(yield* readList(site), ["a.txt one"]);
    }),
  ),
);

test(
  "a folder's version comes back without the files that were deleted for good from it",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1", "b.txt": "B" }, keptIn(site));
      const a = files.find(({ name }) => name === "a.txt");
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* organize({ _tag: "Trash", id: a.id, version: 1 });
      yield* eraseFromLibrary({ item: a.id, version: 1 });
      assert.deepEqual(yield* readList(site, 1), ["a.txt gone", "b.txt B"]);

      const { change } = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      assert.deepEqual(yield* readList(site), ["b.txt B"]);
      yield* undo(change);
      assert.deepEqual((yield* readList(site)).toSorted(), ["a.txt A2", "b.txt B"]);
    }),
  ),
);

test(
  "restoring a folder leaves an archived folder inside it as it is",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A", "old/b.txt": "B" }, keptIn(site));
      const b = files.find(({ name }) => name === "b.txt");
      assert(b);
      const old = yield* idOf(sql`name='old'`);
      yield* organize({ _tag: "Archive", id: old });
      yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      assert.deepEqual(yield* readList(site), ["a.txt A", "old/b.txt B"]);
      assert.equal(yield* placeOf(b.id), old);
    }),
  ),
);

test(
  "undo is refused when it would make archived files replace each other in a circle",
  inLibrary(
    Effect.gen(function* () {
      const contents = { "a.md": "A", "b.md": "B", "c.md": "C" };
      const { files } = yield* save(contents, { into: { project: orchard } });
      const [a, b, c] = files.map(({ id }) => id);
      assert(a && b && c);
      yield* organize({ _tag: "Archive", id: c, replacement: a });
      yield* organize({ _tag: "Archive", id: a, replacement: b });

      const { change } = yield* organize(
        { _tag: "Unarchive", id: c },
        { _tag: "Unarchive", id: a },
      );

      yield* organize({ _tag: "Archive", id: b, replacement: a });
      assert.match(yield* refusalOf(undo(change)), { _tag: "ChangedSince" });
    }),
  ),
);

test(
  "deleting a file for good removes every picture of a folder that showed it",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const contents = { "index.html": "Home", "photo.svg": "<svg>Secret</svg>" };
      const { files } = yield* save(contents, keptIn(site));
      const [, photo] = files;
      assert(photo);
      yield* sql`insert into library_previews(version_id,media_type,data)
        select id,'image/png',decode('00','hex') from library_versions where item_id=${site}`;
      yield* organize({ _tag: "Rename", id: photo.id, name: "pond.svg" });
      const pictures = sql`select count(*)::integer as pictures from library_previews`;
      assert.deepEqual(yield* pictures, [{ pictures: 2 }]);

      yield* organize({ _tag: "Trash", id: photo.id });
      assert.deepEqual(yield* pictures, [{ pictures: 2 }]);
      yield* eraseFromLibrary({ item: photo.id, version: null });
      assert.deepEqual(yield* pictures, [{ pictures: 0 }]);
    }),
  ),
);

test(
  "a version with the same contents and another file name keeps the new name and type",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const { item } = yield* saveItem(
        { "draft.txt": "Hello" },
        { _tag: "New", title: "Demo", project: orchard },
      );

      yield* saveItem({ "final.svg": "Hello" }, { _tag: "Version", item, expectedVersion: 1 });
      assert.deepEqual(
        yield* sql`select path,kind from library_versions where item_id=${item} order by number`,
        [
          { path: "draft.txt", kind: "document" },
          { path: "final.svg", kind: "image" },
        ],
      );
      assert.deepEqual(yield* readTree, ["Project/", "Project/Demo.svg v2"]);
    }),
  ),
);

test(
  "restoring a file in the same batch as trashing an older folder save keeps the file's own version",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "A1" }, keptIn(site));
      const [a] = files;
      assert(a);
      yield* update("a.txt", "A2", a.id, 1);
      yield* organize(
        { _tag: "RestoreVersion", id: a.id, version: 1 },
        { _tag: "Trash", id: site, version: 1 },
      );
      yield* update("a.txt", "A4", a.id, 3);
      yield* organize({ _tag: "Trash", id: site, version: 3 });
      yield* eraseFromLibrary({ item: site, version: 3 });
      assert.deepEqual(yield* contentsOf(a.id), ["A1", "A2", "A1", "A4"]);
    }),
  ),
);

for (const source of ["folder", "file", "unknown"] as const) {
  test(
    `erasure and expiry after restore and undo with ${source} as the source of the file versions`,
    inLibrary(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const site = yield* newFolder("Site", { keepTogether: true });
        const { files } = yield* save({ "a.txt": "A1" }, keptIn(site));
        const [a] = files;
        assert(a);
        yield* update("a.txt", "A2", a.id, 1);

        const { change } = yield* organize(
          { _tag: "RestoreVersion", id: source === "file" ? a.id : site, version: 1 },
          { _tag: "Describe", id: a.id, description: "Draft" },
        );

        if (source === "unknown") {
          yield* sql`update library_change_steps set after=after-'copiedFor'
            where change_id=${change} and item_id=${a.id}`;
        }

        yield* undo(change);
        yield* update("a.txt", "A5", a.id, 4);
        assert.deepEqual(yield* contentsOf(a.id), ["A1", "A2", "A1", "A2", "A5"]);
        yield* organize(
          { _tag: "Trash", id: site, version: 3 },
          { _tag: "Trash", id: site, version: 4 },
        );
        yield* eraseFromLibrary({ item: site, version: 3 });
        yield* age;
        yield* eraseExpired;

        if (source !== "folder") {
          for (const version of [3, 4]) {
            const { shown } = yield* openFromLibrary({ id: a.id, version });
            assert.match(shown, { version, files: [{ deleted: false }] });
            yield* organize({ _tag: "Trash", id: a.id, version });
            yield* eraseFromLibrary({ item: a.id, version });
          }
        }

        assert.deepEqual(yield* contentsOf(a.id), ["A1", "A2", "A5"]);
      }),
    ),
  );
}

test(
  "erasing the first regrouped snapshot keeps a file restored while Keep together was off",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.txt": "First" }, keptIn(site));
      const [file] = files;
      assert(file);
      yield* update("a.txt", "Second", file.id, 1);

      yield* organize({ _tag: "SetFolder", id: site, keepTogether: false });
      yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* contentsOf(file.id), ["Second", "First"]);

      yield* organize({ _tag: "SetFolder", id: site, keepTogether: true });
      yield* update("a.txt", "Latest", file.id, 3);
      yield* organize({ _tag: "Trash", id: site, version: 3 });
      yield* eraseFromLibrary({ item: site, version: 3 });

      assert.deepEqual(yield* contentsOf(file.id), ["Second", "First", "Latest"]);
    }),
  ),
);
