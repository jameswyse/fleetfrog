import { randomUUID } from "node:crypto";

import { Effect, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { libraryUploadsPath } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { receiveFile, saveToLibrary } from "./libraryUploads.ts";
import { describe } from "./testLibrary.ts";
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
  "a save can only remove or update files inside the folder it names",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const other = yield* newFolder("Other");
      const { files } = yield* save({ "x.md": "X" }, { into: { folder: other } });
      const [elsewhere] = files;
      assert(elsewhere);
      yield* save({ "a.md": "A" }, { into: { folder: site } });
      const into = { folder: site, version: 1 };

      const refused = yield* Effect.all([
        refusalOf(save({ "a.md": "A2" }, { into, remove: [other] })),
        refusalOf(save({ "a.md": "A2" }, { into, remove: [elsewhere.id] })),
        refusalOf(save({ "a.md": "A2" }, { remove: [elsewhere.id] })),
        refusalOf(
          save(
            { "x.md": "X2" },
            { into, details: { "x.md": { replaces: { id: elsewhere.id, version: 1 } } } },
          ),
        ),
      ]);

      const missing = { _tag: "NotFound", id: elsewhere.id } as const;
      assert.deepEqual(refused, [{ ...missing, id: other }, missing, missing, missing]);
      assert.deepEqual(yield* readTree, ["Other/", "Other/x.md v1", "Site/ v1", "Site/a.md v1"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a save answers with every file it was sent, even one whose contents didn't change",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const { files } = yield* save({ "a.md": "A" }, { into: { folder: site } });
      const [a] = files;
      assert(a);
      const id = randomUUID();

      const described = {
        id,
        details: { "a.md": { replaces: { id: a.id, version: 1 }, description: "Notes" } },
      };

      const saved = yield* save({ "a.md": "A" }, described);
      assert.deepEqual(saved, { _tag: "Saved", save: id, folder: null, files: [a] });
      yield* save(
        { "a.md": "A2" },
        { details: { "a.md": { replaces: { id: a.id, version: 1 } } } },
      );
      assert.deepEqual(yield* save({ "a.md": "A" }, described), saved);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "an upload that finishes after Keep together was turned off doesn't turn it back on",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });

      const [file] = describe({ "a.md": "A" });
      assert(file);

      const started = yield* saveToLibrary({
        save: randomUUID(),
        into: { folder: site },
        keepTogether: true,
        files: [file],
      }).pipe(asAgent);

      assert(started._tag === "Uploading");
      yield* organize({ _tag: "SetFolder", id: site, keepTogether: false });

      const refused = yield* receiveFile(
        {
          token: started.address.slice(libraryUploadsPath.length + 1),
          path: "a.md",
          offset: 0,
        },
        Stream.make(Buffer.from("A")),
      ).pipe(refusalOf);

      assert.deepEqual(refused, { _tag: "NeedsAgreement", to: "keep a folder together" });
      assert.deepEqual(yield* readTree, ["Site/"]);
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
  "a 1.6 version replaces the whole set, puts files it left out in the Trash, and must be current",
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

      const [logo] = yield* sql`select released,trashed_at is not null as trashed
          from library_items where name='logo.svg'`;

      assert.deepEqual(logo, { released: false, trashed: true });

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

test(
  "a 1.6 website replacement keeps the same subfolder when every file inside changes name",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { item } = yield* saveItem(website, { _tag: "New", title: "Site", project: orchard });
      const assets = sql`select id,description,pinned from library_items where parent_id=${item} and name='assets'`;

      const [{ id }] = yield* assets.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ id: Schema.String })])),
        ),
      );

      yield* organize(
        { _tag: "Describe", id, description: "Art" },
        { _tag: "Pin", id, pinned: true },
      );
      yield* saveItem(
        { "index.html": "Updated", "assets/new.svg": "New" },
        { _tag: "Version", item, expectedVersion: 1 },
      );
      assert.deepEqual(yield* assets, [{ id, description: "Art", pinned: true }]);
      assert.deepEqual(yield* readList(item), ["index.html Updated", "assets/new.svg New"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a 1.6 website replacement can give a file the name of a folder it empties",
  liveEffect(() =>
    Effect.gen(function* () {
      const { item } = yield* saveItem(
        { "index.html": "Home", "docs/index.html": "Guide" },
        { _tag: "New", title: "Site", project: orchard },
      );

      yield* saveItem(
        { "index.html": "Home", docs: "Guide" },
        { _tag: "Version", item, expectedVersion: 1 },
      );
      assert.deepEqual(yield* readTree, [
        "Project/",
        "Project/Site/ v2",
        "Project/Site/docs v1",
        "Project/Site/index.html v1",
      ]);
      assert.deepEqual(yield* readList(item, 1), ["index.html Home", "docs/index.html Guide"]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "editing text keeps a renamed extension while a legacy replacement follows the uploaded file",
  liveEffect(() =>
    Effect.gen(function* () {
      const { item } = yield* saveItem(
        { "plan.txt": "First" },
        { _tag: "New", title: "plan", project: null },
      );

      yield* organize({ _tag: "Rename", id: item, name: "plan.md" });
      const edit = { _tag: "Version", item, expectedVersion: 1, keepName: true } as const;
      yield* saveItem({ "plan.txt": "Second" }, edit);
      assert((yield* readTree).includes("Unsorted/plan.md v2"));
      yield* saveItem({ "plan.txt": "Third" }, { _tag: "Version", item, expectedVersion: 2 });
      assert((yield* readTree).includes("Unsorted/plan.txt v3"));
    }).pipe(Effect.provide(treeLibrary)),
  ),
);
