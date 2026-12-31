import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  asAgent,
  barn,
  newFolder,
  orchard,
  organize,
  readList,
  readTree,
  refusalOf,
  save,
  saveItem,
  treeLibrary,
} from "./testTree.ts";

const website = { "index.html": "Home", "assets/app.js": "One", "assets/logo.svg": "<svg/>" };

const lead = Effect.fnUntraced(function* (folder: string) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select i.keep_together as kept,o.name as opens,v.kind,f.path as lead
    from library_items i left join library_items o on o.id=i.opens_to
      join library_versions v on v.item_id=i.id and v.number=i.last_version
      join library_folder_files f on f.version_id=v.id and f.position=v.lead
    where i.id=${folder}`;

  return found;
});

test(
  "a website saved into a new folder is kept together and opens to its main page",
  liveEffect(() =>
    Effect.gen(function* () {
      const saved = yield* save(website, {
        into: { create: { name: "Site", in: { project: orchard } } },
      }).pipe(asAgent);

      assert(saved.folder);
      const { id } = saved.folder;
      assert.equal(saved.folder.version, 1);
      assert.deepEqual(
        saved.files.map(({ name }) => name),
        ["index.html", "app.js", "logo.svg"],
      );
      assert.deepEqual(yield* lead(id), {
        kept: true,
        opens: "index.html",
        kind: "website",
        lead: "index.html",
      });

      const next = yield* save(
        { ...website, "Assets/App.js": "Two", "assets/new.css": "New" },
        { into: { folder: id, version: 1 } },
      ).pipe(Effect.flip);

      assert.match(next, { _tag: "SchemaError" });

      const updated = yield* save(
        { "index.html": "Home", "assets/App.js": "Two", "assets/new.css": "New" },
        { into: { folder: id, version: 1 }, note: "Tidy the script" },
      );

      assert.equal(updated.folder?.version, 2);
      assert.deepEqual(yield* readList(id), [
        "index.html Home",
        "assets/App.js Two",
        "assets/logo.svg <svg/>",
        "assets/new.css New",
      ]);
      assert.deepEqual(yield* readTree, [
        "Project/",
        "Project/Site/ v2",
        "Project/Site/assets/",
        "Project/Site/assets/app.js v2",
        "Project/Site/assets/logo.svg v1",
        "Project/Site/assets/new.css v1",
        "Project/Site/index.html v1",
      ]);

      const stale = save({ "index.html": "Late" }, { into: { folder: id, version: 1 } });
      assert.match(yield* refusalOf(stale), { _tag: "OutOfDate", files: [{ id, version: 2 }] });
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a taken name is refused with the file that holds it, and an update names that file",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");

      const first = yield* save(
        { "Café.md": "One" },
        { into: { folder: plans }, details: { "Café.md": { description: "Opening hours" } } },
      );

      const [file] = first.files;
      assert(file);
      const clash = save({ "CAFE\u0301.MD": "Two" }, { into: { folder: plans } });

      assert.match(yield* refusalOf(clash), {
        _tag: "NameTaken",
        id: file.id,
        version: 1,
        description: "Opening hours",
      });

      const update = (version: number) =>
        save(
          { "draft.md": `After ${version}` },
          { details: { "draft.md": { replaces: { id: file.id, version } } } },
        );

      const { files } = yield* update(1);
      assert.match(files, [{ id: file.id, name: "Café.md", version: 2 }]);
      assert.match(yield* refusalOf(update(1)), {
        _tag: "OutOfDate",
        files: [{ id: file.id, version: 2 }],
      });
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a save without a folder lists the folders and similar files, and saves nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { description: "Drawings for the shed" });
      const { files } = yield* save({ "irrigation plan.md": "One" }, { into: { folder: plans } });
      const [plan] = files;
      assert(plan);
      const before = yield* readTree;

      assert.match(yield* refusalOf(save({ "Irrigation plans.md": "Two" })), {
        _tag: "NeedsPlace",
        folders: [{ id: plans, path: ["Plans"], description: "Drawings for the shed" }],
        similar: [{ item: plan.id }],
      });
      assert.deepEqual(yield* readTree, before);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "saving again with the same ID finds the first save, even after the file has moved",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const id = randomUUID();
      const options = { id, into: { folder: plans } };
      const first = yield* save({ "a.md": "A" }, options);
      const [file] = first.files;
      assert(file);
      yield* organize({ _tag: "Move", id: file.id, to: { project: barn } });
      assert.deepEqual(yield* save({ "a.md": "A" }, options), first);
      assert.match(yield* Effect.flip(save({ "a.md": "B" }, options)), { _tag: "Conflict" });
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "files named for removal go to the Trash in the same save",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: site } });
      const [a] = files;
      assert(a);
      const next = yield* save({ "a.md": "New" }, { into: { folder: site }, remove: [a.id] });
      assert.equal(next.folder?.version, 2);
      assert.deepEqual(yield* readList(site), ["b.md B", "a.md New"]);
      assert.deepEqual(yield* readList(site, 1), ["a.md A", "b.md B"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a 1.6 save makes a file or a folder kept together, in the project's folder it names",
  liveEffect(() =>
    Effect.gen(function* () {
      const to = { _tag: "New", title: "Lid / drawing", project: orchard } as const;
      yield* saveItem({ "lid.svg": "<svg/>" }, { ...to, folder: "Drawings" });
      yield* saveItem({ "lid.svg": "<svg/>" }, { ...to, folder: "drawings" });
      yield* saveItem(website, { ...to, title: "Site" });
      yield* saveItem({ "todo.md": "- [ ] Paint" }, { ...to, title: "Todo.md", project: null });

      assert.deepEqual(yield* readTree, [
        "Project/",
        "Project/Drawings/",
        "Project/Drawings/Lid - drawing 2.svg v1",
        "Project/Drawings/Lid - drawing.svg v1",
        "Project/Site/ v1",
        "Project/Site/assets/",
        "Project/Site/assets/app.js v1",
        "Project/Site/assets/logo.svg v1",
        "Project/Site/index.html v1",
        "Unsorted/",
        "Unsorted/Todo.md v1",
      ]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a 1.6 version replaces the whole set, keeps files it left out for old saves, and must be current",
  liveEffect(() =>
    Effect.gen(function* () {
      const { item } = yield* saveItem(website, {
        _tag: "New",
        title: "Site",
        project: orchard,
      });

      const version = { _tag: "Version", item } as const;

      const second = yield* saveItem(
        { "assets/app.js": "Two", "index.html": "Home", "b.txt": "x" },
        { ...version, expectedVersion: 1, title: "Main site" },
      );

      assert.equal(second.version, 2);
      assert.deepEqual(yield* readList(item), ["assets/app.js Two", "index.html Home", "b.txt x"]);
      assert.deepEqual((yield* readList(item, 1)).at(-1), "assets/logo.svg <svg/>");
      assert.match(yield* lead(item), { opens: "index.html" });

      const sql = yield* SqlClient.SqlClient;

      const [logo] =
        yield* sql`select released,trashed_at from library_items where name='logo.svg'`;

      assert.deepEqual(logo, { released: true, trashed_at: null });

      const same = yield* saveItem(
        { "assets/app.js": "Two", "index.html": "Home", "b.txt": "x" },
        { ...version, expectedVersion: 2 },
      );

      assert.equal(same.version, 3);

      const stale = saveItem({ "index.html": "Late" }, { ...version, expectedVersion: 2 });
      assert.match(yield* Effect.flip(stale), { _tag: "LibraryVersionOutOfDate", latest: 3 });

      const swapped = yield* saveItem({ assets: "now a file" }, { ...version, expectedVersion: 3 });

      assert.equal(swapped.version, 4);
      assert.deepEqual(yield* readTree, [
        "Project/",
        "Project/Main site/ v4",
        "Project/Main site/assets v1",
      ]);

      const single = yield* saveItem(
        { "a.md": "A" },
        { _tag: "New", title: "Note", project: null },
      );

      const several = saveItem(
        { "a.md": "A", "b.md": "B" },
        { _tag: "Version", item: single.item, expectedVersion: 1 },
      );

      assert.match(yield* refusalOf(several), { _tag: "OneFileOnly" });

      yield* saveItem(
        { "a.html": "<p>A" },
        { _tag: "Version", item: single.item, expectedVersion: 1 },
      );
      assert((yield* readTree).includes("Unsorted/Note.html v2"));
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "two agents can save to one folder at once, but only one can update the same version",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.md": "A" }, { into: { folder: site } });
      const [file] = files;
      assert(file);

      yield* Effect.forEach(
        ["b.md", "c.md", "d.md"],
        (name) => save({ [name]: name }, { into: { folder: site } }),
        { concurrency: "unbounded" },
      );
      assert.equal((yield* readList(site)).length, 4);

      const update = (text: string) =>
        save(
          { "a.md": text },
          { details: { "a.md": { replaces: { id: file.id, version: 1 } } } },
        ).pipe(Effect.result);

      const results = yield* Effect.all([update("Left"), update("Right")], {
        concurrency: "unbounded",
      });

      assert.deepEqual(results.map(({ _tag }) => _tag).toSorted(), ["Failure", "Success"]);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select 1 from library_uploads`, []);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "naming a folder's version updates only files in that folder, and only while it's kept together",
  liveEffect(() =>
    Effect.gen(function* () {
      const other = yield* newFolder("Other");
      yield* save({ "a.txt": "Other" }, { into: { folder: other } });
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "a.txt": "A1", "sub/a.txt": "Sub" }, { into: { folder: site } });

      yield* save({ "a.txt": "A2" }, { into: { folder: site, version: 1 } });
      assert.deepEqual(yield* readList(site), ["a.txt A2", "sub/a.txt Sub"]);
      assert.deepEqual(yield* readTree, [
        "Other/",
        "Other/a.txt v1",
        "Site/ v2",
        "Site/a.txt v2",
        "Site/sub/",
        "Site/sub/a.txt v1",
      ]);

      yield* organize({ _tag: "SetFolder", id: site, keepTogether: false });
      const loose = save({ "a.txt": "A3" }, { into: { folder: site, version: 2 } });
      assert.deepEqual(yield* refusalOf(loose), { _tag: "NotInThisState", id: site });
    }).pipe(Effect.provide(treeLibrary)),
  ),
);
