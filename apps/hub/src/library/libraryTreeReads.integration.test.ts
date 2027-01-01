import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readFolder, readFolders, readRecent } from "./browseLibrary.ts";
import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { commentOnLibrary, readComments } from "./libraryComments.ts";
import { readHistory } from "./libraryHistory.ts";
import { markOpened, openFromLibrary, recordOpened } from "./openEntry.ts";
import { organizeLibrary } from "./organizeLibrary.ts";
import { searchLibrary } from "./searchLibrary.ts";
import {
  asAgent,
  barn,
  limitedTo,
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

import type { Layer } from "effect";

import type { SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";
import type { EntrySort, LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";

const byName = { by: "name", descending: false } as const;

const libraryTest = <A, E>(body: () => Effect.Effect<A, E, Layer.Success<typeof treeLibrary>>) =>
  liveEffect(() => body().pipe(Effect.provide(treeLibrary)));

const fileIn = Effect.fnUntraced(function* (
  into: SaveToLibrary["into"] & {},
  name: string,
  content: string = name,
) {
  const saved = yield* save({ [name]: content }, { into });
  const [file] = saved.files;
  assert(file);

  return file.id;
});

const expire = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
  yield* eraseExpired;
});

const search = (input: LibraryTreeRead["Search"]) =>
  searchLibrary(input).pipe(
    Effect.map((found) => ({ ...found, names: found.entries.map(({ name }) => name) })),
  );

test(
  "a folder lists pins, then folders, then files a page at a time, and counts what's archived",
  libraryTest(() =>
    Effect.gen(function* () {
      const project = { project: orchard };
      const empty = yield* readFolder({ in: project, sort: byName });
      assert.deepEqual(empty, { folder: null, entries: [], archived: 0, next: null });

      yield* fileIn(project, "b.md", "Bees");
      const pinned = yield* fileIn(project, "z.md");
      const old = yield* fileIn(project, "old.md");
      const tools = yield* newFolder("Tools", { in: project, description: "What to take" });
      yield* newFolder("Beds", { in: project });
      yield* fileIn({ folder: tools }, "saw.md");
      yield* organize({ _tag: "Pin", id: pinned, pinned: true }, { _tag: "Archive", id: old });

      const first = yield* readFolder({ in: project, sort: byName, limit: 3 });
      assert.match(first, {
        folder: { name: "Orchard", project: orchard, folder: { files: 3, archived: 1 } },
        archived: 1,
        entries: [
          { name: "z.md", pinned: true, folder: null },
          { name: "Beds", folder: { files: 0 }, contents: null },
          { name: "Tools", description: "What to take", folder: { files: 1 }, path: ["Orchard"] },
        ],
      });
      assert(first.next);
      const rest = yield* readFolder({ in: project, sort: byName, limit: 3, after: first.next });
      assert.match(rest, {
        entries: [{ name: "b.md", contents: { excerpt: "Bees", lead: { path: "b.md" } } }],
        next: null,
      });

      for (const by of ["changed", "size"] as const) {
        const { entries } = yield* readFolder({ in: project, sort: { by, descending: true } });
        assert.equal(entries.length, 4);
      }

      assert.match(yield* readFolder({ in: project, sort: byName, archived: true }), {
        entries: [{ id: old, archived: { reason: null } }],
      });
      assert.match(yield* readFolders(), [
        { name: "Orchard", project: orchard, files: 3 },
        { name: "Beds", files: 0 },
        { id: tools, name: "Tools", files: 1 },
      ]);
    }),
  ),
);

test(
  "the folder tree dates each folder by the newest file inside it",
  libraryTest(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const beds = yield* newFolder("Beds", { in: { project: orchard } });
      const notes = yield* newFolder("Notes", { in: { folder: beds } });
      yield* newFolder("Empty", { in: { folder: beds } });
      const old = yield* fileIn({ folder: beds }, "old.md");
      const recent = yield* fileIn({ folder: notes }, "recent.md");
      const trashed = yield* fileIn({ folder: notes }, "trashed.md");
      yield* organize({ _tag: "Trash", id: trashed });

      yield* sql`update library_items set changed_at=case id when ${old} then '2026-01-01'
        when ${recent} then '2026-03-01' when ${trashed} then '2026-06-01'
        else '2025-01-01' end::timestamptz, created_at='2024-01-01T00:00:00Z'`;

      const folders = yield* readFolders();
      const details = yield* readFolder({ in: { folder: beds }, sort: byName });

      assert(folders.every(({ createdAt }) => createdAt?.startsWith("2024-01-01")));
      assert(details.entries.every(({ createdAt }) => createdAt?.startsWith("2024-01-01")));

      const dates = folders.map(({ name, changedAt }) => [name, changedAt.slice(0, 7)]);

      assert.deepEqual(dates, [
        ["Orchard", "2026-03"],
        ["Beds", "2026-03"],
        ["Empty", "2025-01"],
        ["Notes", "2026-03"],
      ]);
    }),
  ),
);

test(
  "a folder opens to its file until that file leaves it",
  libraryTest(() =>
    Effect.gen(function* () {
      const guide = yield* newFolder("Field guide");
      const index = yield* fileIn({ folder: guide }, "index.md");
      const other = yield* newFolder("Other");
      yield* organize({ _tag: "SetFolder", id: guide, opensTo: index });

      const opened = Effect.gen(function* () {
        const { entry } = yield* openFromLibrary({ id: guide });
        const { entry: file } = yield* openFromLibrary({ id: index });
        const folders = yield* readFolders();

        return [
          entry.folder?.opensTo,
          folders.find(({ id }) => id === guide)?.opensTo,
          file.opens?.name,
        ];
      });

      assert.deepEqual(yield* opened, [index, index, "Field guide"]);
      yield* organize({ _tag: "Move", id: index, to: { folder: other } });
      assert.deepEqual(yield* opened, [null, null, undefined]);
    }),
  ),
);

test(
  "Recent has a row for each save and each thing the person opened or was shown",
  libraryTest(() =>
    Effect.gen(function* () {
      const guide = yield* newFolder("Guides");
      const opened = yield* fileIn({ folder: guide }, "opened.md");
      const shown = yield* fileIn({ folder: guide }, "shown.md");
      yield* fileIn({ folder: guide }, "quiet.md");
      yield* save({ "a.md": "A", "b.md": "B" }, { into: { folder: guide } });

      yield* save(
        { "index.html": "<p>Home", "style.css": "p{}" },
        { into: { create: { name: "Site", in: { folder: guide } } }, keepTogether: true },
      );
      yield* recordOpened(shown, "chat");
      yield* markOpened({ id: opened });

      const rows = (yield* readRecent()).map(({ why, entries }) => ({
        why,
        names: entries.map(({ name }) => name).toSorted(),
      }));

      assert.deepEqual(rows, [
        { why: "opened", names: ["opened.md"] },
        { why: "shown", names: ["shown.md"] },
        { why: "saved", names: ["Site"] },
        { why: "saved", names: ["a.md", "b.md"] },
        { why: "saved", names: ["quiet.md"] },
      ]);

      yield* organize({ _tag: "Trash", id: guide });
      assert.deepEqual(yield* readRecent(), []);
    }),
  ),
);

test(
  "a saved folder filter matches only the named paths within the selected project",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const beds = yield* newFolder("Beds", { in: { folder: plans } });
      const other = yield* newFolder("Plans", { in: { project: barn } });
      yield* fileIn({ folder: beds }, "Lettuce.md");
      yield* fileIn({ folder: plans }, "Herbs.md");
      yield* fileIn({ folder: other }, "Carrots.md");
      yield* fileIn({ project: orchard }, "Tools.md");
      const filter = { projects: [orchard], folders: ["plans", "Plans/Beds"] } as const;
      assert.deepEqual((yield* search(filter)).names.toSorted(), ["Herbs.md", "Lettuce.md"]);
      const root = { projects: [orchard], folders: [null] } as const;
      assert.deepEqual((yield* search(root)).names, ["Tools.md"]);
    }),
  ),
);

test(
  "search finds names, descriptions, notes and text, and a kept-together folder once with its file",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const beds = yield* newFolder("Beds", { description: "Where the heron grass grows" });
      yield* fileIn({ folder: plans }, "Heron grass.md", "Watering");
      yield* fileIn({ folder: plans }, "Care of heron grass.md", "Watering");
      yield* fileIn({ folder: beds }, "text.md", "Cut the heron\n\nand its grass");
      yield* save({ "noted.md": "x" }, { into: { folder: beds }, note: "Drew the heron grass" });
      const archived = yield* fileIn({ folder: plans }, "Old.md", "Heron grass, before");
      yield* organize({ _tag: "Archive", id: archived });
      yield* save(
        { "index.html": "<p>Heron", "parts/grass.css": "p{}" },
        { into: { create: { name: "Pond", in: { folder: plans } } }, keepTogether: true },
      );
      yield* save(
        { "a.md": "About heron grass", "b.md": "More heron grass" },
        { into: { create: { name: "Notes", in: { folder: plans } } }, keepTogether: true },
      );

      const found = yield* search({ text: "heron grass" });
      assert.deepEqual(found.names.slice(0, 2), ["Heron grass.md", "Care of heron grass.md"]);
      assert.deepEqual(found.names.slice(2, 4).toSorted(), ["Beds", "noted.md"]);
      assert.deepEqual(found.names.slice(4), ["Notes", "text.md"]);
      assert.equal(found.archived, 1);
      assert.match(found.entries[4], {
        match: { version: 1, path: "a.md", line: "About heron grass" },
      });

      const paged: string[] = [];
      let after: LibraryTreeRead["Search"]["after"];

      do {
        const page = yield* search({ text: "heron grass", limit: 1, ...(after && { after }) });
        paged.push(...page.names);
        after = page.next ?? undefined;
      } while (after);

      assert.deepEqual(paged, found.names);

      assert.deepEqual((yield* search({ text: "heron", in: { folder: beds } })).names, [
        "noted.md",
        "text.md",
      ]);
      assert.deepEqual((yield* search({ text: "heron grass", archived: true })).names, ["Old.md"]);
      assert.deepEqual((yield* search({ text: "parts/grass" })).names, ["Pond"]);
      assert.deepEqual((yield* search({ text: "nothing like it" })).names, []);
      assert.deepEqual((yield* search({ kinds: ["website"] })).names, ["Pond"]);
      yield* organize({ _tag: "Pin", id: beds, pinned: true });
      assert.deepEqual((yield* search({ pinned: true })).names, ["Beds"]);

      const { entries } = yield* search({ text: "About" });
      assert(entries[0]);
      const { shown } = yield* openFromLibrary({ id: entries[0].id });
      const sha256 = shown?.files[0]?.sha256;
      assert(sha256);
      assert.match(yield* search({ sha256 }), {
        entries: [{ name: "Notes", match: { version: 1, path: "a.md" } }],
      });
    }),
  ),
);

test(
  "the Archive sorts by archive date, name and size across pages",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* fileIn({ folder: plans }, "beds.md", "Beds");
      const long = yield* fileIn({ project: orchard }, "Canopy.md", "Canopy of the old orchard");
      const recent = yield* fileIn({ folder: plans }, "Apples.md", "Apples, by row");

      for (const id of [recent, long, old]) {
        yield* organize({ _tag: "Archive", id });
      }

      const sorted = Effect.fnUntraced(function* (sort: EntrySort) {
        const names: string[] = [];
        let after: LibraryTreeRead["Search"]["after"];

        do {
          const page = yield* search({ archived: true, sort, limit: 1, ...(after && { after }) });
          names.push(...page.names);
          after = page.next ?? undefined;
        } while (after);

        return names;
      });

      assert.deepEqual(yield* sorted({ by: "changed", descending: true }), [
        "beds.md",
        "Canopy.md",
        "Apples.md",
      ]);
      assert.deepEqual(yield* sorted({ by: "name", descending: false }), [
        "Apples.md",
        "beds.md",
        "Canopy.md",
      ]);
      assert.deepEqual(yield* sorted({ by: "size", descending: true }), [
        "Canopy.md",
        "Apples.md",
        "beds.md",
      ]);
    }),
  ),
);

test(
  "a matching line takes precedence over another file's name in an author search",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const into = { folder: site };
      yield* save(
        { "heron.md": "About egret", "egret.md": "About heron" },
        { into, note: "Notes about both" },
      );
      yield* fileIn(into, "other.md", "About heron and egret").pipe(asAgent);

      for (const [text, path] of [
        ["egret", "heron.md"],
        ["heron", "egret.md"],
      ] as const) {
        assert.match(yield* search({ text, authors: [{ kind: "person" }] }), {
          entries: [{ name: "Site", match: { path, line: `About ${text}` } }],
        });
      }
    }),
  ),
);

test(
  "an author and search text must match the same current file in a folder kept together",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const into = { folder: site };
      const home = yield* fileIn(into, "index.html", "Welcome");
      const style = yield* fileIn(into, "style.css", "purple").pipe(asAgent);
      yield* commentOnLibrary({ id: home, action: "add", text: "Update the masthead" });
      yield* commentOnLibrary({ id: style, action: "add", text: "Adjust the palette" });

      const person = { authors: [{ kind: "person" }] } as const;

      for (const criteria of [
        person,
        { text: "masthead" },
        { ...person, text: "masthead" },
        { ...person, text: "Welcome" },
      ]) {
        assert.match(yield* search(criteria), {
          entries: [{ name: "Site", match: { path: "index.html" } }],
        });
        assert.deepEqual((yield* search({ ...criteria, in: into })).names, ["index.html"]);
      }

      for (const text of ["purple", "palette", "style.css"]) {
        assert.deepEqual((yield* search({ ...person, text })).names, []);
      }

      yield* save(
        { "index.html": "New" },
        { into, details: { "index.html": { replaces: { id: home, version: 1 } } } },
      ).pipe(asAgent);
      assert.deepEqual((yield* search(person)).names, []);
    }),
  ),
);

test(
  "a comment match names the file that belongs to a folder kept together",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const home = yield* fileIn({ folder: site }, "index.html", "Home");
      const style = yield* fileIn({ folder: site }, "style.css", "purple");
      yield* commentOnLibrary({ id: home, action: "add", text: "Update the masthead" });
      const byComment = search({ text: "masthead" });
      assert.match(yield* byComment, {
        entries: [{ name: "Site", match: { path: "index.html" } }],
      });
      yield* commentOnLibrary({ id: style, action: "add", text: "Colour the masthead" });
      const first = (yield* byComment).entries[0]?.match?.path;
      assert(first === "index.html" || first === "style.css");
      assert.equal((yield* byComment).entries[0]?.match?.path, first);
      yield* organize({ _tag: "Archive", id: home });
      assert.match(yield* byComment, { entries: [{ match: { path: "style.css" } }] });
      yield* organize({ _tag: "Archive", id: style });
      assert.deepEqual((yield* byComment).names, []);
    }),
  ),
);

test(
  "a search inside a folder kept together, or one below it, finds its files one by one",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });

      const { files } = yield* save(
        { "pond.md": "Reeds", "parts/lid.md": "Reeds", "parts/old.md": "Reeds" },
        { into: { folder: site } },
      );

      const lid = files.find(({ name }) => name === "lid.md");
      const old = files.find(({ name }) => name === "old.md");
      assert(lid && old);
      yield* organize({ _tag: "Archive", id: old.id });
      const { entry } = yield* openFromLibrary({ id: lid.id });
      assert(entry.parent !== null);

      const everywhere = yield* search({ text: "reeds" });
      assert.match(everywhere, { names: ["Site"], archived: 0 });
      const inside = yield* search({ text: "reeds", in: { folder: site } });
      assert.deepEqual(inside.names.toSorted(), ["lid.md", "pond.md"]);
      assert.equal(inside.archived, 1);
      const below = yield* search({ text: "reeds", in: { folder: entry.parent } });
      assert.deepEqual(below.names, ["lid.md"]);
      const parts = yield* search({ text: "parts", in: { folder: site } });
      assert.deepEqual(parts.names, ["parts"]);
    }),
  ),
);

test(
  "search reaches past the newest files to text in old ones",
  libraryTest(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const folder = yield* newFolder("Letters");
      const oldest = yield* fileIn({ folder }, "first.md", "The persimmon ripened");

      yield* sql`insert into library_items(owner,parent_id,is_folder,name,name_key,changed_at)
        select ${owner},${folder},false,n||'.md',n||'.md',clock_timestamp()
        from generate_series(1,3100) n`;
      yield* sql`insert into library_versions(item_id,change_id,number,kind,path,size,sha256,body)
        select i.id,(select id from library_changes limit 1),1,'document',i.name,1,'0','Plums'
        from library_items i where i.last_version=0 and not i.is_folder`;

      assert.match(yield* searchLibrary({ text: "persimmon ripened" }), {
        entries: [{ id: oldest, match: { line: "The persimmon ripened" } }],
        next: null,
      });
      const plums = yield* searchLibrary({ text: "plums" });
      assert.equal(plums.entries.length, 100);
      assert(plums.next);
    }),
  ),
);

test(
  "an old save of a folder still names files that moved, changed or were deleted since",
  libraryTest(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const { folder, files } = yield* save(
        { "a.md": "A", "b.md": "B", "c.md": "C" },
        { into: { create: { name: "Wiki", in: { project: orchard } } }, keepTogether: true },
      );

      assert(folder);
      const [a, b, c] = files;
      assert(a && b && c);
      const elsewhere = yield* newFolder("Elsewhere", { in: { project: barn } });
      yield* organize({ _tag: "Move", id: b.id, to: { folder: elsewhere } });
      yield* save(
        { "a.md": "A2" },
        {
          into: { folder: folder.id },
          details: { "a.md": { replaces: { id: a.id, version: 1 } } },
        },
      );
      yield* sql`delete from library_items where id=${c.id}`;

      const opened = yield* openFromLibrary({ id: folder.id, version: 1 });
      assert.match(opened, {
        entry: { contents: { version: 3 } },
        versions: [{ version: 3 }, { version: 2 }, { version: 1 }],
        shown: {
          version: 1,
          lead: "a.md",
          files: [
            { id: a.id, version: 1, path: "a.md", deleted: false },
            { id: b.id, path: "b.md", deleted: false },
            { id: null, path: "c.md", sha256: null, deleted: true },
          ],
        },
      });

      const limited = yield* openFromLibrary({ id: folder.id, version: 1 }).pipe(
        limitedTo(orchard),
      );

      assert.deepEqual(
        limited.shown?.files.map(({ path }) => path),
        ["a.md"],
      );
    }),
  ),
);

test(
  "a limited client sees only what's inside its projects now, and nobody reads through a trashed folder",
  libraryTest(() =>
    Effect.gen(function* () {
      const project = { project: orchard };
      const mine = yield* newFolder("Mine", { in: project });
      const file = yield* fileIn({ folder: mine }, "secret.md", "Hidden persimmon");
      const hidden = yield* fileIn({ project: barn }, "barn.md", "Hidden persimmon");
      const top = yield* fileIn({ folder: yield* newFolder("Top") }, "top.md", "Hidden persimmon");
      const limited = limitedTo(orchard);

      const seen = Effect.gen(function* () {
        const { names } = yield* search({ text: "persimmon" });
        const recent = (yield* readRecent()).flatMap(({ entries }) => entries.map(({ id }) => id));

        const open = yield* Effect.forEach([file, hidden, top], (id) =>
          openFromLibrary({ id }).pipe(
            Effect.as(true),
            Effect.catchTag("LibraryItemMissing", () => Effect.succeed(false)),
          ),
        );

        const history = yield* readHistory({ id: file }).pipe(
          Effect.map(({ changes }) => changes.length > 0),
          Effect.catchTag("LibraryItemMissing", () => Effect.succeed(false)),
        );

        return { names, recent, open, history, folders: (yield* readFolders()).length };
      }).pipe(limited);

      assert.deepEqual(yield* seen, {
        names: ["secret.md"],
        recent: [file],
        open: [true, false, false],
        history: true,
        folders: 2,
      });

      assert.equal(
        yield* Effect.flip(
          readFolder({ in: { project: orchard }, sort: byName }).pipe(
            limitedTo(barn),
            Effect.flatMap(({ folder }) => Effect.fail(folder)),
          ),
        ),
        null,
      );

      const nothing = { names: [], recent: [], open: [false, false, false], history: false };
      yield* organize({ _tag: "Trash", id: mine });
      assert.deepEqual(yield* seen, { ...nothing, folders: 1 });
      assert.match(yield* openFromLibrary({ id: file }), { trashedAt: /^20/u });
      yield* organize({ _tag: "Restore", id: mine });
      yield* organize({ _tag: "Move", id: mine, to: { project: barn } });
      assert.deepEqual(yield* seen, { ...nothing, folders: 1 });
    }),
  ),
);

test(
  "a folder's history says what each change did, and which ones can still be undone",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const other = yield* newFolder("Other", { in: { project: barn } });

      const { files } = yield* save(
        { "a.md": "A", "b.md": "B" },
        { into: { folder: plans }, note: "Two plans" },
      ).pipe(asAgent);

      const [a, b] = files;
      assert(a && b);
      yield* save(
        { "a.md": "A2" },
        { into: { folder: plans }, details: { "a.md": { replaces: { id: a.id, version: 1 } } } },
      );

      const { change } = yield* organize(
        { _tag: "Rename", id: a.id, name: "First.md" },
        { _tag: "Move", id: b.id, to: { folder: other } },
      );

      const { changes, next } = yield* readHistory({ id: plans });
      assert.equal(next, null);
      assert.match(changes, [
        {
          change,
          canUndo: false,
          what: [
            { id: a.id, did: "renamed", from: "a.md", to: "First.md" },
            { id: b.id, did: "moved", from: "Plans", to: "Other" },
          ],
        },
        { canUndo: false, what: [{ id: a.id, name: "First.md", did: "updated" }] },
        { note: "Two plans", by: { clientLabel: "Shed" }, what: [{ did: "added" }] },
        { what: [{ id: plans, did: "added" }] },
      ]);

      const [limited] = (yield* readHistory({ id: plans }).pipe(limitedTo(orchard))).changes;
      assert.match(limited, { canUndo: false, what: [{ id: a.id, did: "renamed" }] });
      assert.equal(limited?.what.length, 1);

      const page = yield* readHistory({ id: plans, limit: 1 });
      assert(page.next !== null);
      assert.equal((yield* readHistory({ id: plans, after: page.next })).changes.length, 3);

      const renamed = yield* organize({ _tag: "Rename", id: a.id, name: "Second.md" });
      yield* undo(renamed.change);
      const [undone, before] = (yield* readHistory({ id: plans })).changes;
      assert.equal(undone?.canUndo, true);
      assert.equal(before?.canUndo, false);
      assert.match(yield* readHistory({ id: a.id }), {
        changes: [{ what: [{ did: "renamed" }] }, {}, {}, { version: 2 }, { version: 1 }],
      });
      assert.equal(
        (yield* Effect.flip(readHistory({ id: randomUUID() })))._tag,
        "LibraryItemMissing",
      );
    }),
  ),
);

test(
  "a folder's history offers the changes that can be undone, and only those",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const other = yield* newFolder("Other", { in: { project: orchard } });
      const { files } = yield* save({ "a.md": "A" }, { into: { folder: plans } });
      const [a] = files;
      assert(a);

      const check = Effect.fnUntraced(function* (
        id: string,
        expected: Readonly<Record<string, boolean>>,
      ) {
        const { changes } = yield* readHistory({ id });

        for (const [change, canUndo] of Object.entries(expected)) {
          assert.equal(changes.find((found) => found.change === change)?.canUndo, canUndo);
        }
      });

      const { change: moved } = yield* organize({
        _tag: "Move",
        id: a.id,
        to: { folder: other },
      });

      const { change: renamed } = yield* organize({ _tag: "Rename", id: a.id, name: "b.md" });
      yield* check(a.id, { [moved]: false, [renamed]: true });

      const { change: undone } = yield* undo(renamed);
      yield* check(a.id, { [moved]: true, [renamed]: false, [undone]: true });

      const { change: putBack } = yield* undo(undone);
      yield* check(a.id, { [moved]: false, [renamed]: true, [undone]: false, [putBack]: true });

      yield* undo(renamed);
      const { change: pinned } = yield* organize({ _tag: "Pin", id: a.id, pinned: true });
      yield* check(a.id, { [moved]: true, [pinned]: true });
      const { change: unpinned } = yield* organize({ _tag: "Pin", id: a.id, pinned: false });
      yield* check(a.id, { [moved]: true, [pinned]: false, [unpinned]: true });

      yield* undo(moved);
      yield* check(a.id, { [moved]: false });

      const update = (text: string, version: number) =>
        save({ "b.md": text }, { details: { "b.md": { replaces: { id: a.id, version } } } });

      yield* update("A2", 1);

      const { change: restored } = yield* organize({
        _tag: "RestoreVersion",
        id: a.id,
        version: 1,
      });

      yield* check(a.id, { [restored]: true });
      yield* update("A4", 3);
      yield* check(a.id, { [restored]: false });

      const parts = randomUUID();

      const { change: made } = yield* organize({
        _tag: "CreateFolder",
        id: parts,
        name: "Parts",
        in: { folder: plans },
      });

      const { change: unmade } = yield* undo(made);
      yield* check(plans, { [unmade]: true });
      const { change: remade } = yield* undo(unmade);
      yield* check(plans, { [unmade]: false, [remade]: true });
    }),
  ),
);

test(
  "a limited client cannot read or find comments on a trashed version through a kept folder",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      const into = { folder: site };
      const id = yield* fileIn(into, "index.html", "Original");
      yield* commentOnLibrary({ id, action: "add", text: "Fix the masthead" });
      yield* save(
        { "index.html": "Revised" },
        { into, details: { "index.html": { replaces: { id, version: 1 } } } },
      );
      yield* commentOnLibrary({ id, action: "add", text: "Check the footer" });

      const limited = limitedTo(orchard);

      const versions = readComments({ id }).pipe(
        Effect.map((rows) => rows.map((row) => row.version)),
      );

      const visible = Effect.gen(function* () {
        const { shown } = yield* openFromLibrary({ id: site, version: 1 });

        return {
          paths: shown?.files.map((file) => file.path),
          comments: yield* versions,
          outside: (yield* search({ text: "masthead" })).names,
          inside: (yield* search({ text: "masthead", in: into })).names,
        };
      }).pipe(limited);

      const before = yield* visible;
      assert.deepEqual(before, {
        paths: ["index.html"],
        comments: [1, 2],
        outside: ["Site"],
        inside: ["index.html"],
      });
      const trashed = yield* organize({ _tag: "Trash", id, version: 1 });
      assert.deepEqual(yield* visible, { paths: [], comments: [2], outside: [], inside: [] });
      assert.deepEqual(yield* versions, [1, 2]);
      yield* undo(trashed.change);
      assert.deepEqual(yield* visible, before);
    }),
  ),
);

test(
  "a limited client can't read a file through an old save once the file has left its reach",
  libraryTest(() =>
    Effect.gen(function* () {
      const project = { project: orchard };
      const site = yield* newFolder("Site", { in: project, keepTogether: true });

      const { files } = yield* save(
        { "a.txt": "A", "index.html": "Home", "b.txt": "B" },
        { into: { folder: site } },
      );

      const [a, , b] = files;
      assert(a && b);
      const barnSet = yield* newFolder("Set", { in: { project: barn }, keepTogether: true });
      const drafts = yield* newFolder("Drafts", { in: project });

      const listed = openFromLibrary({ id: site, version: 1 }).pipe(
        limitedTo(orchard),
        Effect.map(({ shown }) => ({
          paths: shown?.files.map(({ path }) => path),
          lead: shown?.lead,
        })),
      );

      const leave = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
        yield* eraseExpired;
      });

      const everything = { paths: ["a.txt", "index.html", "b.txt"], lead: "index.html" };
      const withoutA = { paths: ["index.html", "b.txt"], lead: "index.html" };
      assert.deepEqual(yield* listed, everything);

      yield* organize({ _tag: "Move", id: a.id, to: { folder: barnSet } });
      assert.deepEqual(yield* listed, withoutA);
      yield* organize({ _tag: "Trash", id: a.id });
      yield* leave;
      assert.deepEqual(yield* listed, withoutA);

      yield* organize({ _tag: "Move", id: b.id, to: { folder: drafts } });
      assert.deepEqual(yield* listed, withoutA);
      yield* organize({ _tag: "Trash", id: drafts });
      assert.deepEqual(yield* listed, { paths: ["index.html"], lead: "index.html" });
      const history = yield* readHistory({ id: drafts }).pipe(limitedTo(orchard), Effect.flip);
      assert.equal(history._tag, "LibraryItemMissing");
      yield* organize({ _tag: "Restore", id: drafts });
      yield* organize({ _tag: "Move", id: b.id, to: { folder: site } });

      yield* organize({ _tag: "Trash", id: b.id });
      assert.deepEqual(yield* listed, { paths: ["index.html"], lead: "index.html" });
      yield* leave;
      assert.deepEqual(yield* listed, { paths: ["index.html"], lead: "index.html" });
    }),
  ),
);

test(
  "moving a folder by hand shares its older versions, and undoing never does",
  libraryTest(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const client = randomUUID();
      yield* sql`insert into project_grants(owner,id,access,label,project_ids)
        values (${owner},${client},'read','Barn only',${[barn]}::text[])`;

      const site = yield* newFolder("Site", { keepTogether: true });
      const moved = yield* organize({ _tag: "Move", id: site, to: { project: barn } });
      const back = yield* undo(moved.change);
      const file = yield* fileIn({ folder: site }, "12.txt");
      const binned = yield* fileIn({ folder: site }, "13.txt");
      const trashed = yield* organize({ _tag: "Trash", id: binned });
      yield* save({ "14.txt": "New" }, { into: { folder: site }, remove: [file] });
      yield* expire;

      const seen = openFromLibrary({ id: site, version: 1 }).pipe(limitedTo(barn));

      assert.match(yield* refusalOf(undo(back.change)), {
        _tag: "InAnotherProject",
        entries: [{ id: site, name: "Site", project: "Barn" }],
      });

      assert.equal((yield* Effect.flip(seen))._tag, "LibraryItemMissing");

      assert.deepEqual(yield* refusalOf(undo(trashed.change)), {
        _tag: "DeletedSince",
        entries: [{ id: binned, name: "13.txt" }],
      });

      const { results } = yield* organize({ _tag: "Move", id: site, to: { project: barn } });
      assert.match(results[0], { newReaders: [{ client, label: "Barn only" }] });
      assert.match(yield* seen, { shown: { files: [{ path: "12.txt" }] } });
    }),
  ),
);

const seenBy = (project: string, id: string, version: number) =>
  openFromLibrary({ id, version }).pipe(
    limitedTo(project),
    Effect.map(({ shown }) => shown?.files.map(({ path }) => path)),
  );

const canUndo = Effect.fnUntraced(function* (id: string, change: string) {
  const { changes } = yield* readHistory({ id });

  return changes.find((found) => found.change === change)?.canUndo;
});

test(
  "a file that a folder's save left out shows in that folder's older saves, and in no other folder's",
  libraryTest(() =>
    Effect.gen(function* () {
      const plot = yield* newFolder("Plot", { in: { project: orchard }, keepTogether: true });
      const kit = yield* newFolder("Kit", { in: { folder: plot } });
      const assets = yield* newFolder("Assets", { in: { folder: kit } });
      const picture = yield* fileIn({ folder: assets }, "a.png");

      const keepOnly = (...ids: readonly string[]) =>
        Effect.forEach([plot, kit, assets], (id) =>
          organize({ _tag: "SetFolder", id, keepTogether: false }),
        ).pipe(
          Effect.andThen(
            Effect.forEach(ids, (id) => organize({ _tag: "SetFolder", id, keepTogether: true })),
          ),
        );

      yield* keepOnly(assets);
      yield* fileIn({ folder: assets }, "b.png");
      yield* keepOnly(kit);
      yield* fileIn({ folder: kit }, "c.md");

      const listed = Effect.all({
        plot: seenBy(orchard, plot, 1),
        kit: seenBy(orchard, kit, 2),
        assets: seenBy(orchard, assets, 2),
      });

      assert.deepEqual(yield* listed, {
        plot: ["Kit/Assets/a.png"],
        kit: ["Assets/a.png", "Assets/b.png", "c.md"],
        assets: ["a.png", "b.png"],
      });

      yield* save({ "d.md": "D" }, { into: { folder: kit }, remove: [picture] });

      const check = Effect.gen(function* () {
        assert.deepEqual(yield* listed, {
          plot: [],
          kit: ["Assets/a.png", "Assets/b.png", "c.md"],
          assets: ["b.png"],
        });
      });

      yield* check;
      yield* keepOnly();
      yield* check;
      yield* expire;
      yield* check;
      yield* keepOnly(kit);
      yield* check;
    }),
  ),
);

test(
  "undoing a restore leaves older saves showing the files they showed before it",
  libraryTest(() =>
    Effect.gen(function* () {
      const kit = yield* newFolder("Kit", { in: { project: orchard }, keepTogether: true });
      const a = yield* fileIn({ folder: kit }, "a.txt");
      yield* save({ "b.txt": "B" }, { into: { folder: kit }, remove: [a] });

      const restoreAndUndo = Effect.gen(function* () {
        assert.deepEqual(yield* seenBy(orchard, kit, 1), ["a.txt"]);

        const { change } = yield* organize({
          _tag: "RestoreVersion",
          id: kit,
          version: 1,
        });

        assert.deepEqual(yield* seenBy(orchard, kit, 1), ["a.txt"]);
        yield* undo(change);
        assert.deepEqual(yield* seenBy(orchard, kit, 1), ["a.txt"]);
      });

      yield* restoreAndUndo;
      yield* expire;
      yield* restoreAndUndo;
      yield* organize({ _tag: "Restore", id: a });
      yield* organize({ _tag: "Trash", id: a });
      assert.deepEqual(yield* seenBy(orchard, kit, 1), []);
    }),
  ),
);

test(
  "undo never puts anything back into another project, and says where it was",
  libraryTest(() =>
    Effect.gen(function* () {
      const beds = yield* newFolder("Beds", { in: { project: orchard } });
      const file = yield* fileIn({ folder: beds }, "a.txt");
      const moved = yield* organize({ _tag: "Move", id: file, to: { project: barn } });
      assert.equal(yield* canUndo(file, moved.change), false);

      assert.deepEqual(yield* refusalOf(undo(moved.change)), {
        _tag: "InAnotherProject",
        entries: [
          {
            id: file,
            name: "a.txt",
            project: "Orchard",
            to: { folder: beds, path: ["Orchard", "Beds"] },
          },
        ],
      });

      yield* organize({ _tag: "Trash", id: beds });
      const refused = yield* refusalOf(undo(moved.change));
      assert(refused._tag === "InAnotherProject");
      const [{ to }] = refused.entries;
      assert.deepEqual(to.path, ["Orchard"]);
      yield* organize({ _tag: "Move", id: file, to: { folder: to.folder } });
    }),
  ),
);

test(
  "undo never makes a folder again in another project, however it was removed",
  libraryTest(() =>
    Effect.gen(function* () {
      const refusesToRemake = Effect.fnUntraced(function* (
        { change, from }: { readonly change: string; readonly from: string },
        names: string[],
      ) {
        const before = yield* readTree;
        const refused = yield* refusalOf(undo(change));
        assert.equal(yield* canUndo(from, change), false);
        assert(refused._tag === "ChangedSince");
        assert.deepEqual(
          refused.entries.map(({ name }) => name),
          names,
        );
        assert.deepEqual(yield* readTree, before);
      });

      for (const start of [{ project: orchard }, null]) {
        const beds = yield* newFolder("Beds", { in: start });
        const plan = randomUUID();

        const { change: made } = yield* organize(
          {
            _tag: "CreateFolder",
            id: plan,
            name: "Plan",
            in: { folder: beds },
            description: "Sell the west field",
          },
          { _tag: "CreateFolder", id: randomUUID(), name: "Prices", in: { folder: plan } },
        );

        const { change } = yield* undo(made);
        assert.equal(yield* canUndo(beds, change), true);
        yield* organize({ _tag: "Move", id: beds, to: { project: barn } });
        yield* refusesToRemake({ change, from: beds }, ["Prices", "Plan"]);

        yield* organize({ _tag: "Move", id: beds, to: start });

        assert.equal(yield* canUndo(beds, change), true);
        yield* undo(change);
        yield* organize({ _tag: "Rename", id: beds, name: "Old beds" });
      }

      const plot = yield* newFolder("Plot", { in: { project: orchard } });
      const site = yield* newFolder("Site", { in: { folder: plot }, keepTogether: true });
      const file = yield* fileIn({ folder: site }, "a.txt", "One");
      yield* save(
        { "a.txt": "Two" },
        { details: { "a.txt": { replaces: { id: file, version: 1 } } } },
      );
      yield* newFolder("Secret plan", { in: { folder: site } });

      const { change } = yield* organize({
        _tag: "RestoreVersion",
        id: site,
        version: 1,
      });

      yield* organize({ _tag: "Move", id: plot, to: { project: barn } });
      yield* refusesToRemake({ change, from: site }, ["Secret plan"]);
    }),
  ),
);

test(
  "a folder's restore that empties a folder holding an archived file can be undone",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      yield* fileIn({ folder: site }, "a.txt");
      const notes = yield* newFolder("Notes", { in: { folder: site } });
      const old = yield* fileIn({ folder: notes }, "old.txt");
      yield* organize({ _tag: "Archive", id: old });

      const { change } = yield* organize({
        _tag: "RestoreVersion",
        id: site,
        version: 1,
      });

      assert.equal(yield* canUndo(site, change), true);
      yield* undo(change);
      yield* organize({ _tag: "Unarchive", id: old });
      assert.deepEqual(yield* readList(site), ["a.txt a.txt", "Notes/old.txt old.txt"]);
    }),
  ),
);

test(
  "a batch is refused whole when undoing part of it would put something in another project",
  libraryTest(() =>
    Effect.gen(function* () {
      const near = yield* fileIn({ project: orchard }, "near.txt");
      const far = yield* fileIn({ project: orchard }, "far.txt");

      const batch = yield* organize(
        { _tag: "Rename", id: near, name: "renamed.txt" },
        { _tag: "Move", id: far, to: { project: barn } },
      );

      assert.equal(yield* canUndo(near, batch.change), false);
      assert.match(yield* refusalOf(undo(batch.change)), {
        _tag: "InAnotherProject",
        entries: [{ id: far }],
      });
      assert.equal((yield* openFromLibrary({ id: near })).entry.name, "renamed.txt");
    }),
  ),
);

test(
  "a refused undo offers to move a folder back, and not the things inside that only go with it",
  libraryTest(() =>
    Effect.gen(function* () {
      const planting = yield* newFolder("Planting", { in: { project: orchard } });
      const rows = yield* newFolder("Rows", { in: { folder: planting } });
      const fileInside = (name: string) => fileIn({ folder: planting }, name);
      const beds = yield* fileInside("Beds.md");
      const binned = yield* fileInside("Binned.md");
      const archived = yield* fileInside("Archived.md");
      const out = yield* fileInside("Out.md");
      const away = yield* newFolder("Away", { in: { project: orchard } });
      const left = yield* fileIn({ folder: away }, "Left.md");
      yield* save(
        { "Beds.md": "Two" },
        { details: { "Beds.md": { replaces: { id: beds, version: 1 } } } },
      );

      const batch = yield* organize(
        { _tag: "Move", id: planting, to: { project: barn } },
        { _tag: "Rename", id: beds, name: "May.md" },
        { _tag: "Trash", id: beds, version: 1 },
        { _tag: "Rename", id: rows, name: "Beds" },
        { _tag: "Trash", id: binned },
        { _tag: "Archive", id: archived },
        { _tag: "Move", id: out, to: { project: barn } },
        { _tag: "Move", id: left, to: { folder: planting } },
      );

      const refused = yield* refusalOf(undo(batch.change));
      assert(refused._tag === "InAnotherProject");
      assert.deepEqual(
        refused.entries.map(({ name, to }) => [name, to.path]),
        [
          ["Planting", ["Orchard"]],
          ["Out.md", ["Orchard"]],
          ["Left.md", ["Orchard", "Away"]],
        ],
      );
    }),
  ),
);

test(
  "a refused undo leaves out something in the Trash or archived that only goes with its folder",
  libraryTest(() =>
    Effect.gen(function* () {
      const planting = yield* newFolder("Planting", { in: { project: orchard } });
      const rows = yield* newFolder("Rows", { in: { folder: planting } });
      const beds = yield* fileIn({ folder: rows }, "Beds.md");

      for (const [hide, bring] of [
        ["Trash", "Restore"],
        ["Archive", "Unarchive"],
      ] as const) {
        const batch = yield* organize(
          { _tag: "Move", id: rows, to: { project: barn } },
          { _tag: hide, id: beds },
        );

        const refused = yield* refusalOf(undo(batch.change));
        assert(refused._tag === "InAnotherProject");
        assert.deepEqual(
          refused.entries.map(({ id }) => id),
          [rows],
        );

        const { folder } = refused.entries[0].to;
        assert.equal(folder, planting);
        yield* organize({ _tag: "Move", id: rows, to: { folder } }, { _tag: bring, id: beds });
      }
    }),
  ),
);

test(
  "undo still takes something back out of a project",
  libraryTest(() =>
    Effect.gen(function* () {
      const loose = yield* newFolder("Loose");
      const file = yield* fileIn({ folder: loose }, "a.txt");
      const moved = yield* organize({ _tag: "Move", id: file, to: { project: orchard } });
      assert.equal(yield* canUndo(file, moved.change), true);
      const back = yield* undo(moved.change);
      assert.equal(yield* canUndo(file, back.change), false);
      assert.match(yield* refusalOf(undo(back.change)), { _tag: "InAnotherProject" });
    }),
  ),
);

test(
  "undo works as usual for a top-level folder that was once in a project",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: barn } });
      yield* organize({ _tag: "Move", id: plans, to: null });
      let { change } = yield* organize({ _tag: "Trash", id: plans });

      for (const isThere of [true, false, true]) {
        assert.equal(yield* canUndo(plans, change), true);
        change = (yield* undo(change)).change;
        assert.equal((yield* readTree).includes("Plans/"), isThere);
      }
    }),
  ),
);

test(
  "a file whose folder is gone from around it can be restored, undone and restored again",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      const beds = yield* newFolder("Beds", { in: { project: orchard } });

      const { files } = yield* save(
        { "a.txt": "A", "parts/b.txt": "B", "parts/c.txt": "C" },
        { into: { folder: site } },
      );

      const [, b, c] = files;
      assert(b && c);
      yield* organize({ _tag: "Trash", id: b.id });
      yield* organize({ _tag: "Archive", id: c.id });
      yield* saveItem({ "a.txt": "A2" }, { _tag: "Version", item: site, expectedVersion: 3 });
      let { change } = yield* organize({ _tag: "Restore", id: b.id, to: { folder: beds } });

      for (let times = 0; times < 3; times += 1) {
        assert.equal(yield* canUndo(b.id, change), true);
        change = (yield* undo(change)).change;
      }

      yield* organize({ _tag: "Unarchive", id: c.id });
      assert.equal(
        (yield* openFromLibrary({ id: c.id }).pipe(limitedTo(orchard))).entry.name,
        "c.txt",
      );
    }),
  ),
);

test(
  "undo doesn't reach into another project that a file's folder has moved to since",
  libraryTest(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const file = yield* fileIn({ folder: plans }, "a.txt");
      const renamed = yield* organize({ _tag: "Rename", id: file, name: "b.txt" });
      const trashed = yield* organize({ _tag: "Trash", id: file });
      assert.equal(yield* canUndo(plans, trashed.change), true);
      yield* organize({ _tag: "Move", id: plans, to: { project: barn } });

      const refused = Effect.fnUntraced(function* (change: string) {
        assert.equal(yield* canUndo(plans, change), false);
        assert.deepEqual(yield* refusalOf(undo(change)), {
          _tag: "ChangedSince",
          entries: [{ id: file, name: "b.txt" }],
        });
      });

      yield* refused(trashed.change);
      yield* organize({ _tag: "Restore", id: file });
      yield* organize({ _tag: "Move", id: plans, to: { project: orchard } });
      yield* organize({ _tag: "Move", id: plans, to: { project: barn } });
      yield* refused(renamed.change);
    }),
  ),
);

test(
  "undoing a batch that restored an old version in another project shows nobody its files",
  libraryTest(() =>
    Effect.gen(function* () {
      const set = yield* newFolder("Set", { in: { project: barn }, keepTogether: true });
      const secret = yield* fileIn({ folder: set }, "secret.txt");
      yield* organize({ _tag: "Move", id: secret, to: { project: barn } });
      yield* organize({ _tag: "Move", id: set, to: { project: orchard } });
      assert.deepEqual(yield* seenBy(orchard, set, 1), []);

      const batch = yield* organize(
        { _tag: "Move", id: set, to: { project: barn } },
        { _tag: "RestoreVersion", id: set, version: 1 },
      );

      assert.match(yield* refusalOf(undo(batch.change)), { _tag: "InAnotherProject" });
    }),
  ),
);

test(
  "a file whose 30 days run out doesn't show again in an old save of a folder it had left",
  libraryTest(() =>
    Effect.gen(function* () {
      const set = yield* newFolder("Set", { in: { project: barn }, keepTogether: true });
      const plans = yield* newFolder("Plans", { in: { project: barn } });
      const secret = yield* fileIn({ folder: set }, "secret.txt");
      yield* organize({ _tag: "Move", id: secret, to: { folder: plans } });
      yield* organize({ _tag: "Trash", id: secret });
      yield* organize({ _tag: "Move", id: set, to: { project: orchard } });
      yield* organize({ _tag: "Move", id: plans, to: { project: orchard } });
      assert.deepEqual(yield* seenBy(orchard, set, 1), []);
      yield* expire;
      assert.deepEqual(yield* seenBy(orchard, set, 1), []);
    }),
  ),
);

test(
  "deleting a file for good doesn't bring its name back for a client that couldn't open it",
  libraryTest(() =>
    Effect.gen(function* () {
      const set = yield* newFolder("Set", { in: { project: orchard }, keepTogether: true });
      const secret = yield* fileIn({ folder: set }, "secret.txt");
      yield* organize({ _tag: "Move", id: secret, to: { project: barn } });
      yield* organize({ _tag: "Trash", id: secret });
      assert.deepEqual(yield* seenBy(orchard, set, 1), []);
      yield* eraseFromLibrary({ item: secret, version: null });
      assert.deepEqual(yield* seenBy(orchard, set, 1), []);
      assert.match(yield* openFromLibrary({ id: set, version: 1 }), {
        shown: { files: [{ path: "secret.txt", deleted: true }] },
      });
    }),
  ),
);

test(
  "bringing back a version that was hidden names the clients that can open it again",
  libraryTest(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const client = randomUUID();
      yield* sql`insert into project_grants(owner,id,access,label,project_ids)
        values (${owner},${client},'read','Barn only',${[barn]}::text[])`;
      const readers = [{ client, label: "Barn only" }];
      const file = yield* fileIn({ project: barn }, "a.txt");

      yield* save(
        { "a.txt": "Second" },
        { details: { "a.txt": { replaces: { id: file, version: 1 } } } },
      );

      const shown = yield* organize({ _tag: "RestoreVersion", id: file, version: 1 });
      assert.equal(shown.results[0]?.newReaders, undefined);
      yield* organize({ _tag: "Trash", id: file, version: 1 });
      const copied = yield* organize({ _tag: "RestoreVersion", id: file, version: 1 });
      assert.match(copied.results[0], { newReaders: readers });
      const back = yield* organize({ _tag: "Restore", id: file, version: 1 });
      assert.match(back.results[0], { newReaders: readers });

      const set = yield* newFolder("Set", { in: { project: barn }, keepTogether: true });
      const elsewhere = yield* fileIn({ folder: set }, "b.txt");
      yield* organize({ _tag: "Move", id: elsewhere, to: { project: orchard } });
      const whole = yield* organize({ _tag: "RestoreVersion", id: set, version: 1 });
      assert.match(whole.results[0], { newReaders: readers });

      const limited = organize({ _tag: "Restore", id: file, version: 1 }).pipe(limitedTo(barn));
      assert.equal((yield* Effect.flip(limited))._tag, "Denied");
    }),
  ),
);

test(
  "old saves of a folder still open after it stops being kept together",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* save({ "a.txt": "A" }, { into: { folder: site } });
      yield* organize({ _tag: "SetFolder", id: site, keepTogether: false });
      assert.match(yield* openFromLibrary({ id: site }), { versions: [], shown: null });
      assert.match(yield* openFromLibrary({ id: site, version: 1 }), {
        shown: { version: 1, files: [{ path: "a.txt" }] },
      });
      assert.equal(
        (yield* Effect.flip(openFromLibrary({ id: site, version: 9 })))._tag,
        "LibraryVersionMissing",
      );
    }),
  ),
);

test(
  "an empty folder that's kept together opens before anything is saved in it",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      assert.match(yield* openFromLibrary({ id: site }), {
        entry: { contents: null },
        versions: [],
        shown: null,
      });
      assert.equal(
        (yield* Effect.flip(openFromLibrary({ id: site, version: 1 })))._tag,
        "LibraryVersionMissing",
      );
      yield* save({ "a.txt": "A" }, { into: { folder: site } });
      assert.match(yield* openFromLibrary({ id: site }), { shown: { version: 1 } });
    }),
  ),
);

test(
  "an archived file isn't found through the folder it's kept together with",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      yield* fileIn({ folder: site }, "a.txt", "Apples");
      const old = yield* fileIn({ folder: site }, "b.txt", "Medlars");
      assert.deepEqual((yield* search({ text: "medlars" })).names, ["Site"]);
      yield* organize({ _tag: "Archive", id: old });
      assert.deepEqual((yield* search({ text: "medlars" })).names, []);
      assert.deepEqual((yield* search({ text: "apples" })).names, ["Site"]);
    }),
  ),
);

test(
  "a kept folder matches the live save note of a file moved into it",
  libraryTest(() =>
    Effect.gen(function* () {
      const project = { project: orchard };
      const drafts = yield* newFolder("Drafts", { in: project });
      const site = yield* newFolder("Site", { in: project, keepTogether: true });
      const into = { folder: site };

      const { files } = yield* save(
        { "index.html": "Home" },
        { into: { folder: drafts }, note: "Revised the masthead" },
      );

      const [home] = files;
      assert(home);

      yield* organize({ _tag: "Move", id: home.id, to: into });
      const text = "masthead";
      const limited = limitedTo(orchard);
      const found = search({ text }).pipe(limited);
      const inside = search({ text, in: into }).pipe(limited);
      const byPerson = search({ text, authors: [{ kind: "person" }] }).pipe(limited);
      const archived = search({ text, archived: true }).pipe(limited);

      assert.match(yield* found, { entries: [{ name: "Site", match: { path: "index.html" } }] });
      assert.deepEqual((yield* byPerson).names, ["Site"]);
      assert.deepEqual((yield* inside).names, ["index.html"]);
      yield* organize({ _tag: "Archive", id: site });
      assert.equal((yield* found).archived, 1);
      assert.deepEqual((yield* archived).names, ["Site"]);
      yield* organize({ _tag: "Unarchive", id: site });

      yield* save(
        { "index.html": "Revised" },
        { into, details: { "index.html": { replaces: { id: home.id, version: 1 } } } },
      );
      assert.deepEqual((yield* found).names, ["Site"]);
      yield* organize({ _tag: "Trash", id: home.id, version: 1 });
      assert.deepEqual((yield* found).names, []);
      assert.deepEqual((yield* byPerson).names, []);
      assert.deepEqual((yield* inside).names, []);
      yield* organize({ _tag: "Archive", id: site });
      assert.equal((yield* found).archived, 0);
      assert.deepEqual((yield* archived).names, []);
    }),
  ),
);

test(
  "a limited client reads a save's note only while it can open something that save made",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      const elsewhere = yield* newFolder("Elsewhere", { in: { project: barn } });

      const { files } = yield* save(
        { "well.md": "Deep", "gate.md": "Shut" },
        { into: { folder: site }, note: "Drew the hidden well" },
      );

      const well = files.find(({ name }) => name === "well.md");
      const gate = files.find(({ name }) => name === "gate.md");
      assert(well && gate);

      const notes = (id: string) =>
        readHistory({ id }).pipe(
          Effect.map(({ changes }) => changes.flatMap(({ note }) => note ?? [])),
        );

      const limitedNotes = (id: string) => notes(id).pipe(limitedTo(orchard));
      const found = search({ text: "hidden well" }).pipe(limitedTo(orchard));

      const byPerson = search({ text: "hidden well", authors: [{ kind: "person" }] }).pipe(
        limitedTo(orchard),
      );

      const inside = search({ text: "hidden well", in: { folder: site } }).pipe(limitedTo(orchard));
      const said = ["Drew the hidden well"];

      yield* organize({ _tag: "Move", id: well.id, to: { folder: elsewhere } });
      assert.deepEqual(yield* limitedNotes(site), said);
      assert.deepEqual((yield* found).names, ["Site"]);
      assert.match(yield* byPerson, { entries: [{ name: "Site", match: { path: "gate.md" } }] });

      yield* organize({ _tag: "Trash", id: site, version: 1 });
      assert.deepEqual(yield* limitedNotes(gate.id), said);
      assert.deepEqual(yield* limitedNotes(site), said);
      assert.deepEqual((yield* inside).names, ["gate.md"]);
      assert.deepEqual((yield* found).names, []);
      assert.deepEqual((yield* byPerson).names, []);
      yield* organize({ _tag: "Archive", id: site });
      assert.equal((yield* found).archived, 0);
      assert.deepEqual(
        (yield* search({ text: "hidden well", archived: true }).pipe(limitedTo(orchard))).names,
        [],
      );
      yield* organize({ _tag: "Unarchive", id: site });

      yield* organize({ _tag: "Move", id: gate.id, to: { folder: elsewhere } });
      assert.deepEqual(yield* limitedNotes(site), []);
      assert.deepEqual(yield* notes(site), said);

      yield* organize({ _tag: "Archive", id: site });
      assert.equal((yield* found).archived, 0);
      yield* organize({ _tag: "Unarchive", id: site });

      yield* organize({ _tag: "Restore", id: site, version: 1 });
      assert.deepEqual(yield* limitedNotes(site), said);
      assert.deepEqual((yield* found).names, ["Site"]);

      yield* organize({ _tag: "Trash", id: site, version: 1 });
      yield* eraseFromLibrary({ item: site, version: 1 });
      assert.deepEqual(yield* limitedNotes(site), []);
    }),
  ),
);

test(
  "a limited client reads the note of a tidy-up while its history shows what the tidy-up did there",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { in: { project: orchard }, keepTogether: true });
      const beds = yield* newFolder("Beds", { in: { project: orchard } });
      const elsewhere = yield* newFolder("Elsewhere", { in: { project: barn } });
      const gate = yield* fileIn({ folder: beds }, "gate.md");

      const { change } = yield* organizeLibrary({
        change: randomUUID(),
        steps: [{ _tag: "Move", id: gate, to: { folder: site } }],
        note: "Put the gate away",
      });

      const note = readHistory({ id: site }).pipe(
        Effect.map(({ changes }) => changes.find((entry) => entry.change === change)?.note),
      );

      yield* fileIn({ folder: site }, "path.md");
      yield* organize({ _tag: "Trash", id: site, version: 1 });
      assert.equal(yield* note.pipe(limitedTo(orchard)), "Put the gate away");

      yield* organize({ _tag: "Move", id: gate, to: { folder: elsewhere } });
      assert.equal((yield* note.pipe(limitedTo(orchard))) ?? null, null);
      assert.equal(yield* note, "Put the gate away");
    }),
  ),
);

test(
  "pinning a file while restoring its folder still lets you undo an earlier description change",
  libraryTest(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });
      const id = yield* fileIn({ folder: site }, "a.txt", "One");
      yield* save({ "a.txt": "Two" }, { details: { "a.txt": { replaces: { id, version: 1 } } } });

      const { change } = yield* organize({ _tag: "Describe", id, description: "Draft" });
      yield* organize(
        { _tag: "RestoreVersion", id: site, version: 1 },
        { _tag: "Pin", id, pinned: true },
      );
      assert.equal(yield* canUndo(id, change), true);
      yield* undo(change);
      const { entry } = yield* openFromLibrary({ id });
      assert.match(entry, { pinned: true, description: null });
    }),
  ),
);

test(
  "a file that moved to another project doesn't name the folder it was uploaded in",
  libraryTest(() =>
    Effect.gen(function* () {
      const id = yield* fileIn({ project: barn }, "Ledgers/plan.md", "Plan");
      yield* organize({ _tag: "Move", id, to: { project: orchard } });

      const { entry, shown } = yield* openFromLibrary({ id }).pipe(limitedTo(orchard));
      const { entries } = yield* searchLibrary({ text: "Ledgers" }).pipe(limitedTo(orchard));

      assert(shown);
      assert.equal(shown.lead, "plan.md");
      assert.deepEqual(
        shown.files.map(({ path }) => path),
        ["plan.md"],
      );
      assert.equal(entry.contents?.lead?.path, "plan.md");
      assert.equal(entries.length, 0);
    }),
  ),
);
