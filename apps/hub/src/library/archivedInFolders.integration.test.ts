import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readFolder } from "./browseLibrary.ts";
import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { trash, unarchiveItem } from "./itemEdits.ts";
import { commentOnLibrary, readComments } from "./libraryComments.ts";
import { openFromLibrary } from "./openEntry.ts";
import { readTrash } from "./readTrash.ts";
import { searchLibrary } from "./searchLibrary.ts";
import {
  asAgent,
  barn,
  limitedTo,
  newFolder,
  orchard,
  organize,
  readTree,
  refusalOf,
  save,
  saveItem,
  treeLibrary,
  undo,
} from "./testTree.ts";

import type { Layer } from "effect";

const inLibrary = <E>(check: Effect.Effect<void, E, Layer.Success<typeof treeLibrary>>) =>
  liveEffect(() => check.pipe(Effect.provide(treeLibrary)));

const readArchive = searchLibrary({ archived: true }).pipe(
  Effect.map(({ entries }) => entries.map(({ name, path }) => [...path, name].join("/"))),
);

const fileIn = Effect.fnUntraced(function* (folder: string, name: string) {
  const { files } = yield* save({ [name]: name }, { into: { folder } });
  const [file] = files;
  assert(file);

  return file.id;
});

const expire = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
  yield* eraseExpired;
});

const trashStep = (id: string) => organize({ _tag: "Trash", id });
const trashAsBefore = (item: string) => trash({ item, version: null });
const erase = (item: string) => eraseFromLibrary({ item, version: null });

for (const { title, remove, goes } of [
  { title: "expires", remove: trashStep, goes: () => expire },
  { title: "is permanently deleted", remove: trashStep, goes: erase },
  {
    title: "is deleted by an agent and expires",
    remove: (id: string) => trashStep(id).pipe(asAgent),
    goes: () => expire,
  },
  { title: "is deleted by an older client", remove: trashAsBefore, goes: erase },
]) {
  test(
    `an archived file stays in the Archive when its folder ${title}`,
    inLibrary(
      Effect.gen(function* () {
        const outer = yield* newFolder("Outer", { in: { project: orchard }, keepTogether: true });
        const plans = yield* newFolder("Plans", { in: { folder: outer } });
        const old = yield* fileIn(plans, "Old.md");
        const gone = yield* fileIn(plans, "Gone.md");

        yield* save(
          { "Old.md": "Second" },
          { details: { "Old.md": { replaces: { id: old, version: 1 } } } },
        );
        yield* commentOnLibrary({ id: old, action: "add", text: "Keep this" });
        yield* organize({ _tag: "Pin", id: old, pinned: true }, { _tag: "Archive", id: old });

        yield* remove(outer);
        assert.deepEqual(yield* readArchive, ["Orchard/Outer/Plans/Old.md"]);
        assert.match(yield* readTrash(), [{ item: outer, folder: { files: 1, archived: 1 } }]);

        yield* goes(outer);
        assert.deepEqual(yield* readArchive, ["Orchard/Old.md"]);
        assert.deepEqual(yield* readTrash(), []);

        assert.match(yield* openFromLibrary({ id: old, version: 1 }).pipe(limitedTo(orchard)), {
          entry: { pinned: true, archived: { reason: null } },
          versions: [{ version: 2 }, { version: 1 }],
          shown: { version: 1, files: [{ id: old, missing: false }] },
        });
        assert.match(yield* readComments({ id: old }), [{ text: "Keep this" }]);
        yield* openFromLibrary({ id: old }).pipe(limitedTo(barn), Effect.flip);
        yield* openFromLibrary({ id: gone }).pipe(Effect.flip);

        yield* organize({ _tag: "Unarchive", id: old });
        assert.deepEqual(yield* readTree, ["Project/", "Project/Old.md v2"]);
      }),
    ),
  );
}

test(
  "an archived file is still archived after its folder is deleted, brought back and deleted again",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* fileIn(plans, "Old.md");
      yield* organize({ _tag: "Archive", id: old });
      let { change } = yield* trashStep(plans);

      for (const isThere of [true, false, true, false]) {
        change = (yield* undo(change)).change;
        assert.equal((yield* readTree).includes("Plans/"), isThere);
        assert.deepEqual(yield* readArchive, ["Plans/Old.md"]);
      }

      yield* organize({ _tag: "Restore", id: plans });
      yield* organize({ _tag: "Unarchive", id: old });
      assert.deepEqual(yield* readTree, ["Plans/", "Plans/Old.md v1"]);
    }),
  ),
);

test(
  "restoring an archived file asks for a folder while its own is in the Trash, and after it's gone",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const beds = yield* newFolder("Beds");
      const [first, second] = [yield* fileIn(plans, "First.md"), yield* fileIn(plans, "Second.md")];
      const archived = yield* organize({ _tag: "Archive", id: first });
      yield* organize({ _tag: "Archive", id: second });
      yield* trashStep(plans);

      assert.match(yield* refusalOf(organize({ _tag: "Unarchive", id: first })), {
        _tag: "FolderGone",
        id: plans,
      });
      yield* organize({ _tag: "Unarchive", id: second, to: { folder: beds } });

      yield* erase(plans);
      assert.deepEqual(yield* readArchive, ["First.md"]);
      assert.match(yield* refusalOf(organize({ _tag: "Unarchive", id: first })), {
        _tag: "FolderGone",
      });
      assert.match(yield* refusalOf(undo(archived.change)), {
        _tag: "ChangedSince",
        entries: [{ id: first }],
      });

      yield* unarchiveItem({ item: first });
      assert.deepEqual(yield* readTree, [
        "Beds/",
        "Beds/Second.md v1",
        "Unsorted/",
        "Unsorted/First.md v1",
      ]);
    }),
  ),
);

test(
  "an archived folder and everything in it outlives the folder it came from",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const site = yield* newFolder("Site", { in: { folder: plans }, keepTogether: true });
      const page = yield* fileIn(site, "index.html");
      const draft = yield* fileIn(site, "draft.html");
      yield* organize({ _tag: "Archive", id: draft }, { _tag: "Archive", id: site });
      yield* trashStep(plans);

      assert.deepEqual(yield* readArchive, ["Orchard/Plans/Site"]);
      assert.match(
        yield* readFolder({ in: { folder: site }, sort: { by: "name", descending: false } }),
        { entries: [{ id: draft }, { id: page }] },
      );

      yield* erase(plans);
      assert.deepEqual(yield* readArchive, ["Orchard/Site"]);
      yield* organize({ _tag: "Unarchive", id: site });
      assert.deepEqual(yield* readTree, [
        "Project/",
        "Project/Site/ v3",
        "Project/Site/index.html v1",
      ]);
      yield* organize({ _tag: "Unarchive", id: draft });
    }),
  ),
);

test(
  "an archived file shows in the Archive once the folder it was kept together with is deleted",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      yield* fileIn(site, "index.html");
      const draft = yield* fileIn(site, "draft.html");
      yield* organize({ _tag: "Archive", id: draft });
      assert.deepEqual(yield* readArchive, []);

      yield* trashStep(site);
      assert.deepEqual(yield* readArchive, ["Orchard/Site/draft.html"]);
      yield* organize({ _tag: "Restore", id: site });
      assert.deepEqual(yield* readArchive, []);

      yield* organize({ _tag: "Archive", id: site });
      yield* trashStep(site);
      assert.deepEqual(yield* readArchive, ["Orchard/Site/draft.html"]);
      yield* expire;
      assert.deepEqual(yield* readArchive, ["Orchard/draft.html"]);
      assert.match(yield* openFromLibrary({ id: draft }), { shown: { files: [{ id: draft }] } });
    }),
  ),
);

test(
  "deleting an archived file still deletes it, and it goes with nothing else",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* fileIn(plans, "Old.md");
      yield* organize({ _tag: "Archive", id: old });
      yield* trashStep(plans);
      yield* trashStep(old);
      assert.deepEqual(yield* readArchive, []);
      assert.match(yield* Effect.map(readTrash(), (found) => found.map(({ item }) => item)), [
        old,
        plans,
      ]);
      yield* expire;
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`select id from library_items`, []);
    }),
  ),
);

test(
  "saving a folder again keeps an archived file in its project when its own folder is in the Trash",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      yield* fileIn(site, "index.html");
      const assets = yield* newFolder("assets", { in: { folder: site } });
      const images = yield* newFolder("img", { in: { folder: assets } });
      const logo = yield* fileIn(images, "logo.svg");
      yield* organize({ _tag: "Archive", id: logo });
      yield* trashStep(images);
      assert.deepEqual(yield* readArchive, ["Orchard/Site/assets/img/logo.svg"]);

      const { version } = yield* openFromLibrary({ id: site }).pipe(
        Effect.map(({ versions: [latest] }) => latest ?? assert.fail("The site has a version.")),
      );

      yield* saveItem(
        { "index.html": "New home" },
        { _tag: "Version", item: site, expectedVersion: version },
      );

      const { entry } = yield* openFromLibrary({ id: logo }).pipe(limitedTo(orchard));
      assert.deepEqual(entry.path, ["Orchard", "Site", "img"]);
    }),
  ),
);

test(
  "an archived file stays in its project when its folder and the one above it are deleted in turn",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const old = yield* newFolder("Old", { in: { folder: plans } });
      const notes = yield* fileIn(old, "Notes.md");
      yield* organize({ _tag: "Archive", id: notes });
      yield* trashStep(old);
      yield* trashStep(plans);

      yield* erase(plans);
      assert.deepEqual(yield* readArchive, ["Orchard/Old/Notes.md"]);
      yield* openFromLibrary({ id: notes }).pipe(limitedTo(orchard));

      yield* erase(old);
      assert.deepEqual(yield* readArchive, ["Orchard/Notes.md"]);
      yield* openFromLibrary({ id: notes }).pipe(limitedTo(orchard));
      yield* openFromLibrary({ id: notes }).pipe(limitedTo(barn), Effect.flip);
    }),
  ),
);

test(
  "an archived file deleted after its folder is restored to the Archive of its project",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const old = yield* fileIn(plans, "Old.md");
      yield* organize({ _tag: "Archive", id: old });
      yield* trashStep(plans);
      yield* trashStep(old);
      yield* erase(plans);

      yield* organize({ _tag: "Restore", id: old });
      assert.deepEqual(yield* readArchive, ["Orchard/Old.md"]);
      yield* openFromLibrary({ id: old }).pipe(limitedTo(orchard));
      yield* openFromLibrary({ id: old }).pipe(limitedTo(barn), Effect.flip);
    }),
  ),
);

test(
  "an archived file deleted from a folder that's saved again is restored to its project",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      yield* fileIn(site, "index.html");
      const images = yield* newFolder("img", { in: { folder: site } });
      const logo = yield* fileIn(images, "logo.svg");
      yield* organize({ _tag: "Archive", id: logo });
      yield* trashStep(logo);

      const { version } = yield* openFromLibrary({ id: site }).pipe(
        Effect.map(({ versions: [latest] }) => latest ?? assert.fail("The site has a version.")),
      );

      yield* saveItem(
        { "index.html": "New home" },
        { _tag: "Version", item: site, expectedVersion: version },
      );

      yield* organize({ _tag: "Restore", id: logo });
      const { entry } = yield* openFromLibrary({ id: logo }).pipe(limitedTo(orchard));
      assert.deepEqual(entry.path, ["Orchard", "Site"]);
      yield* openFromLibrary({ id: logo }).pipe(limitedTo(barn), Effect.flip);
    }),
  ),
);

test(
  "an earlier version lists an archived file while the file's own folder is in the Trash",
  inLibrary(
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      const images = yield* newFolder("img", { in: { folder: site } });
      const logo = yield* fileIn(images, "logo.svg");
      yield* fileIn(images, "gone.svg");
      yield* organize({ _tag: "Archive", id: logo });

      const filesOf = (version: number) =>
        openFromLibrary({ id: site, version }).pipe(
          limitedTo(orchard),
          Effect.map(({ shown }) => shown?.files.map(({ path }) => path).toSorted()),
        );

      assert.deepEqual(yield* filesOf(2), ["img/gone.svg", "img/logo.svg"]);

      yield* trashStep(images);
      assert.deepEqual(yield* filesOf(2), ["img/logo.svg"]);

      yield* organize({ _tag: "Unarchive", id: logo, to: { project: barn } });
      yield* organize({ _tag: "Archive", id: logo });
      assert.deepEqual(yield* filesOf(2), []);
    }),
  ),
);

test(
  "a file deleted from an archived folder can be put back, unless the folder was archived since",
  inLibrary(
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old", { in: { folder: plans } });
      const notes = yield* fileIn(old, "Notes.md");
      const archived = yield* organize({ _tag: "Archive", id: plans });
      const deleted = yield* trashStep(notes);
      yield* undo(deleted.change);

      assert.match(yield* openFromLibrary({ id: notes }), {
        entry: { parent: old, path: ["Plans", "Old"] },
        trashedAt: null,
      });
      assert.deepEqual(yield* readArchive, ["Plans"]);

      yield* undo(archived.change);
      const again = yield* trashStep(notes);
      yield* organize({ _tag: "Archive", id: plans });
      assert.match(yield* refusalOf(undo(again.change)), {
        _tag: "ChangedSince",
        entries: [{ id: notes }],
      });
    }),
  ),
);
