import { randomUUID } from "node:crypto";

import { Effect, Random } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { organizeLibrary } from "./organizeLibrary.ts";
import { readPageStorage, savePageStorage } from "./savePageStorage.ts";
import {
  asAgent,
  newFolder,
  orchard,
  organize,
  owner,
  readList,
  readTree,
  refusalOf,
  save,
  treeLibrary,
  undo,
} from "./testTree.ts";

import type { OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

const inLibrary = <E>(check: Effect.Effect<void, E, Effect.Services<typeof everything>>) =>
  liveEffect(() => check.pipe(Effect.provide(treeLibrary)));

const everything = Effect.all([
  readTree,
  organize({ _tag: "Pin", id: "", pinned: true }),
  save({}),
]);

test(
  "moves, renames and archives apply together, and one undo puts them all back",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old");
      const { files } = yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: plans } });
      const [a, b] = files;
      assert(a && b);
      const before = yield* readTree;

      const { change, results } = yield* organize(
        { _tag: "Move", id: plans, to: { folder: old } },
        { _tag: "Rename", id: a.id, name: "swap" },
        { _tag: "Rename", id: b.id, name: "a.md" },
        { _tag: "Rename", id: a.id, name: "b.md" },
        { _tag: "Move", id: old, to: { project: orchard } },
      );

      assert.match(results[0], { name: "Plans", files: 2, path: ["Orchard", "Old"] });

      const after = yield* readTree;
      assert.deepEqual(after, [
        "Project/",
        "Project/Old/",
        "Project/Old/Plans/",
        "Project/Old/Plans/a.md v1",
        "Project/Old/Plans/b.md v1",
      ]);

      yield* undo(change);
      assert.deepEqual(yield* readTree, [
        "Old/",
        "Plans/",
        "Plans/a.md v1",
        "Plans/b.md v1",
        "Project/",
      ]);
      assert.deepEqual(before.length, 4);

      const archived = yield* organize({ _tag: "Archive", id: a.id, reason: "Out of date" });
      yield* organize({ _tag: "Rename", id: b.id, name: "A.md" });
      assert.match(yield* refusalOf(undo(archived.change)), { _tag: "NameTaken", id: b.id });
    }),
  ),
);

test(
  "an undo is refused when something it would put back has changed since",
  inLibrary(
    Effect.gen(function* () {
      const left = yield* newFolder("Left");
      const right = yield* newFolder("Right", { in: { folder: left } });
      const out = yield* organize({ _tag: "Move", id: right, to: null });
      yield* organize({ _tag: "Move", id: left, to: { folder: right } });

      const refused = yield* refusalOf(undo(out.change));
      assert.match(refused, { _tag: "ChangedSince" });
      assert.deepEqual(yield* readTree, ["Right/", "Right/Left/"]);

      const named = yield* organize({ _tag: "Rename", id: left, name: "West" });
      const described = yield* organize({ _tag: "Describe", id: left, description: "Reeds" });

      assert.deepEqual(yield* refusalOf(undo(named.change)), {
        _tag: "ChangedSince",
        entries: [{ id: left, name: "Left" }],
      });

      yield* undo(described.change);
      assert.deepEqual(yield* readTree, ["Right/", "Right/West/"]);
    }),
  ),
);

test(
  "changes are undone one after another, newest first, but not past one that was put back",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.md": "A" }, { into: { folder: plans } });
      const [a] = files;
      assert(a);
      const start = yield* readTree;

      const first = yield* organize(
        { _tag: "Rename", id: a.id, name: "one.md" },
        { _tag: "Move", id: plans, to: { project: orchard } },
      );

      const middle = yield* readTree;
      const second = yield* organize({ _tag: "Rename", id: a.id, name: "two.md" });
      const third = yield* organize({ _tag: "Trash", id: plans });

      yield* undo(third.change);
      const undone = yield* undo(second.change);
      assert.deepEqual(yield* readTree, middle);

      const putBack = yield* undo(undone.change);
      assert.match(yield* refusalOf(undo(first.change)), {
        _tag: "ChangedSince",
        entries: [{ id: a.id }],
      });

      yield* undo(putBack.change);
      const back = yield* undo(first.change);
      assert.deepEqual(yield* readTree, [...start, "Project/"]);

      yield* undo(back.change);
      assert.deepEqual(yield* readTree, middle);
      yield* undo(first.change);
      assert.deepEqual(yield* readTree, [...start, "Project/"]);
    }),
  ),
);

test(
  "older versions brought back one after another are undone the same way",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { keepTogether: true });
      const { files } = yield* save({ "a.md": "A" }, { into: { folder: plans } });
      const [a] = files;
      assert(a);

      const update = (text: string, version: number) =>
        save(
          { "a.md": text },
          { into: { folder: plans }, details: { "a.md": { replaces: { id: a.id, version } } } },
        );

      yield* update("A2", 1);
      yield* update("A3", 2);
      const first = yield* organize({ _tag: "RestoreVersion", id: a.id, version: 1 });
      const second = yield* organize({ _tag: "RestoreVersion", id: a.id, version: 2 });
      assert.deepEqual(yield* readList(plans), ["a.md A2"]);

      yield* undo(second.change);
      assert.deepEqual(yield* readList(plans), ["a.md A"]);
      yield* undo(first.change);
      assert.deepEqual(yield* readList(plans), ["a.md A3"]);
    }),
  ),
);

test(
  "a pin doesn't stop an earlier change from being undone, and stays",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old", { in: { project: orchard } });
      const { files } = yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: plans } });
      const [a, b] = files;
      assert(a && b);
      const start = yield* readTree;

      const tidied = yield* organize(
        { _tag: "Move", id: a.id, to: { folder: old } },
        { _tag: "Move", id: b.id, to: { folder: old } },
      );

      const pinned = yield* organize({ _tag: "Pin", id: a.id, pinned: true });
      yield* undo(tidied.change);
      assert.deepEqual(yield* readTree, start);

      assert.deepEqual(yield* sql`select id from library_items where pinned`, [{ id: a.id }]);

      yield* organize({ _tag: "Pin", id: a.id, pinned: false });
      assert.match(yield* refusalOf(undo(pinned.change)), { _tag: "ChangedSince" });
    }),
  ),
);

test(
  "one refused step leaves the whole batch unapplied, and a preview changes nothing",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: plans } });
      const [a, b] = files;
      assert(a && b);
      const before = yield* readTree;

      const clash = organize(
        { _tag: "Rename", id: plans, name: "Drawings" },
        { _tag: "Rename", id: b.id, name: "A.MD" },
      );

      assert.match(yield* Effect.flip(clash), {
        step: 1,
        reason: { _tag: "NameTaken", id: a.id, name: "a.md", version: 1 },
      });

      const preview = yield* organizeLibrary({
        change: randomUUID(),
        preview: true,
        steps: [{ _tag: "Rename", id: plans, name: "Drawings" }],
      });

      assert.match(preview, { preview: true, results: [{ name: "Drawings", files: 2 }] });
      assert.deepEqual(yield* readTree, before);
      const sql = yield* SqlClient.SqlClient;
      const changes = yield* sql`select kind from library_changes order by sequence`;
      assert.deepEqual(changes, [{ kind: "organize" }, { kind: "save" }]);
    }),
  ),
);

test(
  "a batch can make a folder, fill it and then put it in the Trash or the Archive",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { files } = yield* save({ "a.md": "A" }, { into: { project: orchard } });
      const [a] = files;
      assert(a);
      const [trashed, archived, kept] = [randomUUID(), randomUUID(), randomUUID()];
      const named = { _tag: "CreateFolder", name: "Plans", in: null } as const;

      yield* organize(
        { ...named, id: trashed },
        { _tag: "Move", id: a.id, to: { folder: trashed } },
        { _tag: "Trash", id: trashed },
        { ...named, id: archived },
        { _tag: "Archive", id: archived, reason: "Finished" },
        { ...named, id: kept },
        { _tag: "Pin", id: kept, pinned: true },
      );

      assert.deepEqual(yield* readTree, ["Plans/", "Project/"]);
      assert.deepEqual(
        yield* sql`select i.id,i.trashed_at is not null as trashed,i.pinned,a.reason
          from library_items i left join library_archives a on a.item_id=i.id
          where i.id=any(${[trashed, archived, kept]}::uuid[])
          order by array_position(${[trashed, archived, kept]}::uuid[],i.id)`,
        [
          { id: trashed, trashed: true, pinned: false, reason: null },
          { id: archived, trashed: false, pinned: false, reason: "Finished" },
          { id: kept, trashed: false, pinned: true, reason: null },
        ],
      );
    }),
  ),
);

test(
  "agents need the person's agreement for top-level folders and for keeping a folder together",
  inLibrary(
    Effect.gen(function* () {
      const id = randomUUID();

      const create = (agreed: boolean) =>
        organizeLibrary({
          change: randomUUID(),
          agreed,
          steps: [{ _tag: "CreateFolder", id, name: "Shed", in: null }],
        }).pipe(asAgent);

      assert.match(yield* refusalOf(create(false)), { _tag: "NeedsAgreement" });
      yield* create(true);

      const keep = organizeLibrary({
        change: randomUUID(),
        steps: [{ _tag: "SetFolder", id, keepTogether: true }],
      }).pipe(asAgent);

      assert.match(yield* refusalOf(keep), { to: "keep a folder together" });

      yield* organizeLibrary({
        change: randomUUID(),
        steps: [
          {
            _tag: "CreateFolder",
            id: randomUUID(),
            name: "Site",
            in: { folder: id },
            keepTogether: true,
          },
        ],
      }).pipe(asAgent);
    }),
  ),
);

test(
  "an agent's undo needs the same agreement as the change it makes",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const off = yield* organize({ _tag: "SetFolder", id: site, keepTogether: false });
      const refused = yield* undo(off.change).pipe(asAgent, refusalOf);
      assert.deepEqual(refused, { _tag: "NeedsAgreement", to: "keep a folder together" });
      yield* undo(off.change, { agreed: true }).pipe(asAgent);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select keep_together from library_items where id=${site}`, [
        { keep_together: true },
      ]);

      const moved = yield* organize({ _tag: "Move", id: site, to: { project: orchard } });
      const top = yield* undo(moved.change).pipe(asAgent, refusalOf);
      assert.deepEqual(top, { _tag: "NeedsAgreement", to: "add a top-level folder" });
      yield* undo(moved.change);
      assert.deepEqual(yield* readTree, ["Project/", "Site/"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a folder kept together can't hold another one, and a project's folder can't be one",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const other = yield* newFolder("Other", { in: { project: orchard }, keepTogether: true });
      const parts = yield* newFolder("Parts", { in: { folder: site } });

      const nested = yield* refusalOf(organize({ _tag: "Move", id: other, to: { folder: parts } }));
      assert.match(nested, { _tag: "KeptTogether", id: other });

      const inner = organize({ _tag: "SetFolder", id: parts, keepTogether: true });
      assert.match(yield* refusalOf(inner), { _tag: "KeptTogether", id: parts });

      const outer = yield* newFolder("Outer");
      yield* organize({ _tag: "Move", id: site, to: { folder: outer } });
      const above = organize({ _tag: "SetFolder", id: outer, keepTogether: true });
      assert.match(yield* refusalOf(above), { _tag: "KeptTogether", id: site });

      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql`select id from library_items where project_id=${orchard}`;
      const project = organize({ _tag: "SetFolder", id: String(row?.id), keepTogether: true });
      assert.match(yield* refusalOf(project), { _tag: "ProjectFolder" });
    }),
  ),
);

test(
  "things in the Trash and the Archive come back to their folder, or ask for one when it's gone",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: plans } });
      const [a, b] = files;
      assert(a && b);

      yield* organize({ _tag: "Trash", id: a.id }, { _tag: "Archive", id: b.id });
      yield* save({ "a.md": "New", "b.md": "New" }, { into: { folder: plans } });
      yield* organize({ _tag: "Restore", id: a.id }, { _tag: "Unarchive", id: b.id });

      assert.deepEqual(yield* readTree, [
        "Plans/",
        "Plans/a 2.md v1",
        "Plans/a.md v1",
        "Plans/b 2.md v1",
        "Plans/b.md v1",
      ]);

      yield* organize({ _tag: "Trash", id: a.id }, { _tag: "Trash", id: plans });
      assert.match(yield* refusalOf(organize({ _tag: "Restore", id: a.id })), {
        _tag: "FolderGone",
        id: plans,
      });
      assert.match(yield* refusalOf(organize({ _tag: "Rename", id: b.id, name: "c.md" })), {
        _tag: "NotInThisState",
      });

      yield* organize({ _tag: "Restore", id: a.id, to: { project: orchard } });
      assert.deepEqual(yield* readTree, ["Project/", "Project/a 2.md v1"]);
      yield* organize({ _tag: "Restore", id: plans });
      assert.deepEqual((yield* readTree).length, 6);
    }),
  ),
);

test(
  "restoring an older file adds a version, and the only version can't go to the Trash",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.md": "One" }, { into: { folder: plans } });
      const [a] = files;
      assert(a);
      yield* save(
        { "a.md": "Two" },
        { details: { "a.md": { replaces: { id: a.id, version: 1 } } } },
      );

      const { change } = yield* organize({ _tag: "RestoreVersion", id: a.id, version: 1 });
      const sql = yield* SqlClient.SqlClient;
      const bodies = sql`select body from library_versions where item_id=${a.id} order by number`;
      assert.deepEqual(yield* bodies, [{ body: "One" }, { body: "Two" }, { body: "One" }]);

      yield* undo(change);
      assert.deepEqual((yield* bodies).at(-1), { body: "Two" });

      const all = organize(
        { _tag: "Trash", id: a.id, version: 1 },
        { _tag: "Trash", id: a.id, version: 2 },
        { _tag: "Trash", id: a.id, version: 3 },
        { _tag: "Trash", id: a.id, version: 4 },
      );

      assert.match(yield* Effect.flip(all), { step: 3, reason: { _tag: "OnlyVersion" } });
      const trashed = yield* organize({ _tag: "Trash", id: a.id, version: 4 });
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.md v3"]);
      yield* undo(trashed.change);
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/a.md v4"]);
    }),
  ),
);

test(
  "restoring a folder kept together brings back its files without taking moved ones",
  inLibrary(
    Effect.gen(function* () {
      const notes = yield* newFolder("Notes");
      const site = yield* newFolder("Site", { keepTogether: true });

      const { files } = yield* save(
        { "index.html": "Home", "assets/a.css": "A", "assets/b.css": "B", "c.txt": "C" },
        { into: { folder: site } },
      );

      const ids = new Map(files.map(({ id, name }) => [name, id]));
      const idOf = (name: string) => ids.get(name) ?? "";

      yield* organize(
        { _tag: "Rename", id: idOf("a.css"), name: "main.css" },
        { _tag: "Trash", id: idOf("b.css") },
        { _tag: "Move", id: idOf("c.txt"), to: { folder: notes } },
      );
      assert.deepEqual(yield* readList(site), ["index.html Home", "assets/main.css A"]);

      yield* save(
        { "extra.txt": "Extra", "index.html": "Next" },
        { into: { folder: site, version: 2 } },
      );
      const restored = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });

      assert.deepEqual(yield* readList(site), [
        "index.html Home",
        "assets/a.css A",
        "assets/b.css B",
        "c.txt C",
      ]);
      assert.deepEqual(yield* readTree, [
        "Notes/",
        "Notes/c.txt v1",
        "Site/ v4",
        "Site/assets/",
        "Site/assets/a.css v1",
        "Site/assets/b.css v1",
        "Site/c.txt v1",
        "Site/index.html v3",
      ]);

      yield* undo(restored.change);
      assert.deepEqual(yield* readList(site), [
        "index.html Next",
        "assets/main.css A",
        "extra.txt Extra",
      ]);
    }),
  ),
);

test(
  "a folder kept together always lists exactly what's in it, whatever changes",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const inside = yield* newFolder("Parts", { in: { folder: site } });
      const outside = yield* newFolder("Outside");
      const places = [site, inside, outside];
      const ids: string[] = [];

      const moves = (id: string, folder: string, step: number): readonly OrganizeStep[] => [
        { _tag: "Move", id, to: { folder } },
        { _tag: "Rename", id, name: `r${step}.txt` },
        { _tag: "Trash", id },
        { _tag: "Restore", id },
        { _tag: "Move", id: inside, to: { folder: folder === inside ? site : folder } },
      ];

      for (let step = 0; step < 60; step += 1) {
        const id = ids[yield* Random.nextIntBetween(0, Math.max(ids.length, 1))];
        const folder = places[yield* Random.nextIntBetween(0, places.length)] ?? site;
        const action = yield* Random.nextIntBetween(0, 7);
        const move = id === undefined ? undefined : moves(id, folder, step)[action];

        if (move) {
          yield* organize(move).pipe(Effect.catchTag("LibraryRefused", () => Effect.void));
        } else {
          const { files } = yield* save({ [`${step}.txt`]: String(step) }, { into: { folder } });
          ids.push(...files.map((file) => file.id));
        }

        const listed = yield* sql`select f.path as place,f.file_version_id as version
          from library_folder_files f where version_id=(select id from library_versions
            where item_id=${site} order by number desc limit 1) order by f.path collate "C"`;

        const actual = yield* sql`with recursive tree as (
            select id,'' as path from library_items where id=${site}
            union all
            select i.id,t.path||'/'||i.name from library_items i join tree t on i.parent_id=t.id
            where i.trashed_at is null and i.archived_at is null and not i.released
          )
          select substr(t.path,2) as place,v.id as version from tree t
            join library_versions v on v.item_id=t.id and v.path is not null
          where v.number=(select max(number) from library_versions where item_id=t.id)
          order by t.path collate "C"`;

        assert.deepEqual(listed, actual);
      }
    }).pipe(Random.withSeed("orchard")),
  ),
);

test(
  "an undo is refused when it would leave a file without a version or archives pointing in a circle",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.md": "A1", "b.md": "B" }, { into: { folder: plans } });
      const [a, b] = files;
      assert(a && b);
      const replaces = { id: a.id, version: 1 };
      yield* save({ "a.md": "A2" }, { details: { "a.md": { replaces } } });
      yield* organize({ _tag: "Trash", id: a.id, version: 1 });
      const restored = yield* organize({ _tag: "Restore", id: a.id, version: 1 });
      yield* organize({ _tag: "Trash", id: a.id, version: 2 });
      const file = { id: a.id, name: "a.md" };
      const refusal = yield* refusalOf(undo(restored.change));
      assert.deepEqual(refusal, { _tag: "ChangedSince", entries: [file] });

      yield* organize({ _tag: "Archive", id: a.id, replacement: b.id });
      const { change } = yield* organize({ _tag: "Unarchive", id: a.id });
      yield* organize({ _tag: "Archive", id: b.id, replacement: a.id });
      const circle = yield* refusalOf(undo(change));
      assert.deepEqual(circle, { _tag: "ChangedSince", entries: [file] });
    }),
  ),
);

test(
  "a save can't be undone",
  inLibrary(
    Effect.gen(function* () {
      const { save: id } = yield* save({ "a.md": "A" }, { into: { project: orchard } });
      const refusal = yield* refusalOf(undo(id));
      assert.deepEqual(refusal, { _tag: "NotInThisState", id });
    }),
  ),
);

test(
  "undoing a folder's restore removes the folders it made",
  inLibrary(
    Effect.gen(function* () {
      const notes = yield* newFolder("Notes");
      const site = yield* newFolder("Site", { keepTogether: true });

      const { files } = yield* save({ "sub/a.txt": "A", "b.txt": "B" }, { into: { folder: site } });

      const [a] = files;
      assert(a);
      yield* organize({ _tag: "Move", id: a.id, to: { folder: notes } });
      const sql = yield* SqlClient.SqlClient;
      const [sub] = yield* sql`select id from library_items where name='sub'`;
      yield* organize({ _tag: "Trash", id: String(sub?.id) });
      const before = yield* readTree;

      const { change } = yield* organize({ _tag: "RestoreVersion", id: site, version: 1 });
      assert.deepEqual(yield* readList(site), ["sub/a.txt A", "b.txt B"]);
      yield* undo(change);
      assert.deepEqual(
        (yield* readTree).map((line) => line.replace(/ v\d+$/u, "")),
        before.map((line) => line.replace(/ v\d+$/u, "")),
      );
      assert.deepEqual(yield* readList(site), ["b.txt B"]);
    }),
  ),
);

test(
  "page values set at the same time through both calls are all kept",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const { files } = yield* save({ "a.html": "<p>A</p>" }, { into: { folder: plans } });
      const [file] = files;
      assert(file);
      const set = (key: string) => ({ _tag: "Set", key, value: key }) as const;

      yield* overlapWrites(
        savePageStorage({ item: file.id, change: set("first") }).pipe(
          asAgent,
          Effect.provide(PreferencesStore.layer),
        ),
        organize({ _tag: "SetPageValue", id: file.id, change: set("second") }),
      );

      const { entries, revision } = yield* readPageStorage(owner, file.id);
      assert.deepEqual(entries, [
        ["first", "first"],
        ["second", "second"],
      ]);
      assert.equal(revision, 2);
    }),
  ),
);
