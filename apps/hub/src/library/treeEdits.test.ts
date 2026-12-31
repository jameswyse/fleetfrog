import { Effect, Random } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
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

import type { OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

const everything = Effect.all([
  organize({ _tag: "Pin", id: "", pinned: true }),
  save({}),
  eraseFromLibrary({ item: "", version: null }),
]);

const inLibrary = <E>(check: Effect.Effect<void, E, Effect.Services<typeof everything>>) =>
  liveEffect(() => check.pipe(Effect.provide(treeLibrary)));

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

const refusals = new Set([
  "LibraryRefused",
  "LibraryItemMissing",
  "LibraryVersionMissing",
  "LibraryFileUnexpected",
]);

const attempt = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catch((error) => (refusals.has(error._tag) ? Effect.void : Effect.die(error))),
  );

const placeOf = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [found] = yield* sql`select parent_id as parent from library_items where id=${id}`;

  return found?.parent;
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
      yield* undo(restored.change);
      assert.deepEqual((yield* contentsOf(a.id)).at(-1), "A3");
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
  "undoing a move back to another project is refused once the file has a newer version",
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
        { moved: id, name: "a.txt", version: 2 },
        { moved: beds, name: "Beds", version: 3 },
      ];

      for (const { moved, name, version } of moves) {
        const to = { project: barn };
        const { change } = yield* organize({ _tag: "Move", id: moved, to });
        yield* update("a.txt", "Private", id, version);
        assert.deepEqual(yield* refusalOf(undo(change)), {
          _tag: "ChangedSince",
          entries: [{ id: moved, name }],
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
  "whatever is moved, hidden, deleted or undone, every file keeps contents and every folder lists what's in it",
  inLibrary(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const site = yield* newFolder("Site", { keepTogether: true });
      const other = yield* newFolder("Other", { keepTogether: true });
      const inside = yield* newFolder("Parts", { in: { folder: site } });
      const plain = yield* newFolder("Plain");
      const folders = [site, site, other, inside, plain];
      const files: string[] = [];
      const changes: string[] = [];

      const pick = <Item>(items: readonly Item[]) =>
        Random.nextIntBetween(0, Math.max(items.length, 1)).pipe(
          Effect.map((index) => items[index]),
        );

      const broken = sql`
        select 'empty' as problem,i.id from library_items i
          where not i.is_folder and not i.released and not exists (select 1 from library_versions
            where item_id=i.id and trashed_at is null and not released)
        union all
        select 'unlisted',v.id from library_versions v join library_items i on i.id=v.item_id
          where i.released and not exists (select 1 from library_folder_files
            where file_version_id=v.id)
        union all
        (with recursive tree as (
            select id as top,id,'' as path from library_items where keep_together
            union all
            select t.top,i.id,t.path||'/'||i.name from library_items i join tree t on i.parent_id=t.id
            where i.trashed_at is null and i.archived_at is null and not i.released
          ), actual as (
            select t.top,substr(t.path,2) as path,(select id from library_versions
              where item_id=t.id and trashed_at is null and not released
              order by number desc limit 1) as version
            from tree t join library_items i on i.id=t.id and not i.is_folder
          ), listed as (
            select s.item_id as top,f.path,f.file_version_id as version
            from (select distinct on (item_id) item_id,id from library_versions
              where item_id in (select id from library_items where keep_together)
                and trashed_at is null order by item_id,number desc) s
              join library_folder_files f on f.version_id=s.id
          )
          select 'list',top from (
            (select * from actual except select * from listed)
            union all (select * from listed except select * from actual)) differing)`;

      for (let step = 0; step < 150; step += 1) {
        const id = yield* pick(files);
        const folder = (yield* pick(folders)) ?? site;
        const kept = (yield* pick([site, other])) ?? site;
        const version = yield* Random.nextIntBetween(1, 12);
        const past = yield* pick(changes);

        const steps: readonly OrganizeStep[] =
          id === undefined
            ? []
            : [
                { _tag: "Move", id, to: { folder } },
                { _tag: "Rename", id, name: `r${step}.txt` },
                { _tag: "Trash", id },
                { _tag: "Restore", id },
                { _tag: "Archive", id },
                { _tag: "Unarchive", id },
                { _tag: "Trash", id, version: 1 + (version % 3) },
                { _tag: "Restore", id, version: 1 + (version % 3) },
                { _tag: "RestoreVersion", id, version: 1 + (version % 3) },
                { _tag: "Trash", id: kept, version },
                { _tag: "Trash", id: kept, version },
                { _tag: "Restore", id: kept, version },
                { _tag: "RestoreVersion", id: kept, version },
              ];

        const [latest] = yield* sql`select max(number) as number from library_versions
          where item_id=${id ?? null} and trashed_at is null and not released`;

        const replaced = { id: id ?? "", version: Number(latest?.number ?? 1) };

        const actions = [
          ...steps.map((chosen) =>
            organize(chosen).pipe(
              Effect.map(({ change }) => changes.push(change)),
              attempt,
            ),
          ),
          save({ [`${step}.txt`]: String(step) }, keptIn(folder)).pipe(
            Effect.map((saved) => files.push(...saved.files.map((file) => file.id))),
            attempt,
          ),
          ...(id === undefined
            ? []
            : [
                attempt(update("any.txt", `Edit ${step}`, replaced.id, replaced.version)),
                attempt(eraseFromLibrary({ item: id, version: null })),
                attempt(eraseFromLibrary({ item: id, version: 1 + (version % 3) })),
                attempt(eraseFromLibrary({ item: kept, version })),
                attempt(eraseFromLibrary({ item: kept, version })),
              ]),
          ...(past === undefined ? [] : [attempt(undo(past)), attempt(undo(past))]),
        ];

        yield* (yield* pick(actions)) ?? Effect.void;
        assert.deepEqual(yield* broken, []);
      }
    }).pipe(Random.withSeed("orchard")),
  ),
);
