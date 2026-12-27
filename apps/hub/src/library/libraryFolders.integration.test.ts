import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { LibraryFolderNeedsProject } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { describe, librarySetup, newest } from "./testLibrary.ts";

import type { LibraryEdit } from "@fleetfrog/protocol/library/libraryItem";

const contents = { "a.md": "Water the beds" };

test(
  "a project keeps one spelling of each folder, and an item leaves its folder when its project does",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, save, project, create, sql } = yield* librarySetup;
      const other = randomUUID();
      yield* create(other, dashboard, "remote:example.test/other");

      const saveAs = (title: string, folder?: string) =>
        save(contents, { to: { _tag: "New", title, project, ...(folder && { folder }) } }).pipe(
          Effect.map(({ item }) => item),
        );

      const first = yield* saveAs("First", "Site Reports");
      const second = yield* saveAs("Second", "site reports");
      const third = yield* saveAs("Third");

      const edit = (change: typeof LibraryEdit.Type) =>
        editor
          .client("EditLibraryItem", change)
          .pipe(Effect.andThen(dashboard("LibraryItem", { item: change.item })));

      assert.match(yield* edit({ item: third }), { project, folder: null, pinned: false });
      assert.match(yield* edit({ item: third, folder: "Drawings", pinned: true }), {
        title: "Third",
        project,
        folder: "Drawings",
        pinned: true,
      });

      const inFolder = (folder: string | null) =>
        dashboard("LibraryItems", { sort: newest, folders: [folder] }).pipe(
          Effect.map(({ items }) => items.map(({ item }) => item)),
        );

      assert.deepEqual(yield* inFolder("Site Reports"), [second, first]);
      assert.deepEqual(yield* inFolder("site reports"), [second, first]);
      assert.deepEqual(yield* inFolder(null), []);
      assert.match(yield* dashboard("LibraryCounts", {}), [
        { folder: "Drawings", items: 1 },
        { folder: "Site Reports", items: 2 },
      ]);

      assert.match(yield* edit({ item: first, project: other }), { project: other, folder: null });
      yield* edit({ item: first, folder: "Site Reports" });
      assert.match(yield* edit({ item: second, project: other }), { folder: "Site Reports" });
      assert.deepEqual(
        yield* Effect.flip(edit({ item: second, project: null, folder: "A" })),
        new LibraryFolderNeedsProject(),
      );
      assert.match(yield* edit({ item: second }), { project: other, folder: "Site Reports" });
      assert.match(yield* edit({ item: second, project: null }), { project: null, folder: null });

      assert.match((yield* recordedEntries(sql, ["Library"])).slice(3, 4), [
        { event: { _tag: "LibraryItemChanged" }, detail: { folder: "Drawings", pinned: true } },
      ]);
    }),
  ),
);

test(
  "items filed at the same moment agree on one spelling of a new folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, project } = yield* librarySetup;

      const items = yield* Effect.forEach(["One", "Two", "Three", "Four"], (title) =>
        save(contents, { to: { _tag: "New", title, project } }),
      );

      const spellings = ["Reports", "reports", "REPORTS", "rePorts"];

      yield* Effect.all(
        [
          ...items.map(({ item }, index) =>
            dashboard("EditLibraryItem", { item, folder: spellings[index] ?? null }),
          ),
          ...spellings.map((folder) =>
            save(contents, { to: { _tag: "New", title: folder, project, folder } }),
          ),
        ],
        { concurrency: "unbounded" },
      );

      const counts = yield* dashboard("LibraryCounts", {});
      assert.deepEqual(
        counts.map(({ items: filed }) => filed),
        [8],
      );
    }),
  ),
);

test(
  "a client saving a new item hears which folders the project has, unless it used one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, save, start, project, dashboard } = yield* librarySetup;

      const saving = (title: string, folder?: string) => ({
        save: randomUUID(),
        to: { _tag: "New" as const, title, project, ...(folder && { folder }) },
        files: describe(contents),
      });

      assert(!("folders" in (yield* start(editor.client, saving("Early")))));
      yield* save(contents, { to: { _tag: "New", title: "Plan", project, folder: "Reports" } });
      assert.match(yield* start(editor.client, saving("Loose")), { folders: ["Reports"] });
      assert.match(yield* start(editor.client, saving("Near", "Report")), { folders: ["Reports"] });
      assert(!("folders" in (yield* start(editor.client, saving("Filed", "reports")))));
      assert(!("folders" in (yield* start(dashboard, saving("By hand")))));
    }),
  ),
);

test(
  "a project's items can be read folder by folder, and paging and Previous and Next follow that order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, project } = yield* librarySetup;

      const saved = yield* Effect.forEach(
        [
          { title: "Loose", folder: undefined },
          { title: "Old report", folder: "Reports" },
          { title: "Sketch", folder: "drawings" },
          { title: "New report", folder: "Reports" },
          { title: "Start here", folder: "Reports" },
        ],
        ({ title, folder }) =>
          save(contents, { to: { _tag: "New", title, project, ...(folder && { folder }) } }),
      );

      const start = saved.at(-1)?.item;
      assert(start);
      yield* dashboard("EditLibraryItem", { item: start, pinned: true });

      const readAll = Effect.fnUntraced(function* (
        order: Pick<Parameters<typeof dashboard<"LibraryItems">>[1], "sort" | "sections">,
      ) {
        const read = { ...order, projects: [project], limit: 2 } as const;
        const pages = [yield* dashboard("LibraryItems", read)];

        for (let next = pages[0]?.next; next; next = pages.at(-1)?.next) {
          pages.push(yield* dashboard("LibraryItems", { ...read, after: next }));
        }

        return pages.flatMap(({ items }) => items);
      });

      const newestFirst = yield* readAll({ sort: newest, sections: "folder" });
      assert.deepEqual(
        newestFirst.map(({ title }) => title),
        ["Start here", "Sketch", "New report", "Old report", "Loose"],
      );
      assert.deepEqual(
        (yield* readAll({ sort: { by: "title", descending: true }, sections: "pinned" })).map(
          ({ title }) => title,
        ),
        ["Start here", "Sketch", "Old report", "New report", "Loose"],
      );

      const [latest, sketch, report] = newestFirst;
      assert(latest && sketch && report);
      assert.deepEqual(
        yield* dashboard("LibraryNeighbours", {
          sort: newest,
          sections: "folder",
          projects: [project],
          item: sketch.item,
        }),
        { previous: start, next: report.item, position: 2, total: 5 },
      );

      assert.match(
        (yield* dashboard("LibraryCounts", {})).find(({ folder }) => folder === "Reports"),
        { items: 3, latest: latest.savedAt },
      );
    }),
  ),
);

test(
  "pinned items come first in their project, and paging and Previous and Next follow that order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, project } = yield* librarySetup;

      const items = yield* Effect.forEach(["One", "Two", "Three", "Four"], (title) =>
        save(contents, { to: { _tag: "New", title, project } }).pipe(
          Effect.map(({ item }) => item),
        ),
      );

      const [one, two, three, four] = items;
      assert(one && two && three && four);
      yield* dashboard("EditLibraryItem", { item: one, pinned: true });
      yield* dashboard("EditLibraryItem", { item: three, pinned: true });

      const read = { sort: newest, projects: [project], limit: 3 } as const;
      const first = yield* dashboard("LibraryItems", read);
      assert(first.next);
      const rest = yield* dashboard("LibraryItems", { ...read, after: first.next });
      const order = [...first.items, ...rest.items].map(({ item }) => item);

      assert.deepEqual(order, [three, one, four, two]);
      assert.match(yield* dashboard("LibraryNeighbours", { ...read, item: four }), {
        previous: one,
        next: two,
        position: 3,
      });
      assert.deepEqual(
        (yield* dashboard("LibraryItems", { sort: newest })).items.map(({ item }) => item),
        [four, three, two, one],
      );
    }),
  ),
);

test(
  "a Library editor can rename a folder only when every item is editable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, reader, project, save, sql, start, put } = yield* librarySetup;
      const folder = "Plans";

      const add = (title: string) =>
        save(contents, { to: { _tag: "New", title, project, folder } });

      const first = yield* add("Pump");
      const second = yield* add("Valve");
      const rename = { project, folder, name: "Drawings" };
      assert.equal(
        (yield* Effect.flip(reader.client("RenameLibraryFolder", rename)))._tag,
        "Denied",
      );
      yield* dashboard("TrashFromLibrary", { item: second.item, version: null });
      assert.equal(
        (yield* Effect.flip(editor.client("RenameLibraryFolder", rename)))._tag,
        "Denied",
      );
      assert.equal((yield* dashboard("LibraryItem", { item: first.item })).folder, folder);
      yield* dashboard("RestoreToLibrary", { item: second.item, version: null });

      const upload = yield* start(editor.client, {
        save: randomUUID(),
        to: { _tag: "New", title: "Pipe", project, folder },
        files: describe(contents),
      });

      yield* editor.client("RenameLibraryFolder", rename);
      yield* put(upload.address, "a.md", contents["a.md"]);

      for (const { item } of [first, second, upload]) {
        assert.equal((yield* dashboard("LibraryItem", { item })).folder, rename.name);
      }

      const edits = (yield* recordedEntries(sql, ["Library"])).filter(
        ({ event }) => event._tag === "LibraryItemChanged",
      );

      assert.match(edits, [
        { by: { viaClient: true }, detail: { folder: "Drawings" } },
        { by: { viaClient: true }, detail: { folder: "Drawings" } },
      ]);
    }),
  ),
);

test(
  "a folder rename keeps item links, pins and access, including items restored from trash",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, reader, save, project, create, grant, owner, download } =
        yield* librarySetup;

      const other = randomUUID();
      yield* create(other, dashboard, "remote:example.test/other");
      const folder = "Reports";

      const add = (title: string, destination = project, name = folder) =>
        save(contents, { to: { _tag: "New", title, project: destination, folder: name } });

      const first = yield* add("First");
      const second = yield* add("Second");
      const hidden = yield* add("Elsewhere", other);
      yield* add("Existing", project, "Drawings");
      yield* dashboard("EditLibraryItem", { item: first.item, pinned: true });
      yield* dashboard("TrashFromLibrary", { item: second.item, version: null });
      const limited = yield* grant(owner, "read", [project]);
      const rename = { project, folder, name: "Site reports" };

      for (const client of [limited.client, reader.client, editor.client]) {
        assert.equal((yield* Effect.flip(client("RenameLibraryFolder", rename)))._tag, "Denied");
      }

      assert.equal(
        (yield* Effect.flip(dashboard("RenameLibraryFolder", { ...rename, name: "drawings" })))
          ._tag,
        "LibraryFolderTaken",
      );
      assert.equal((yield* dashboard("LibraryItem", { item: first.item })).folder, folder);
      yield* dashboard("RenameLibraryFolder", rename);
      assert.equal(
        (yield* Effect.flip(dashboard("RenameLibraryFolder", rename)))._tag,
        "LibraryFolderMissing",
      );
      yield* dashboard("RenameLibraryFolder", {
        ...rename,
        folder: rename.name,
        name: "Site Reports",
      });
      yield* dashboard("RestoreToLibrary", { item: second.item, version: null });

      for (const saved of [first, second]) {
        assert.match(
          yield* limited.client("LibraryItem", { item: saved.item, version: saved.version }),
          {
            folder: "Site Reports",
            project,
            pinned: saved === first,
          },
        );

        const downloaded = yield* download(saved, "a.md", {
          headers: { authorization: `Bearer ${limited.env.FLEETFROG_TOKEN}` },
        });

        assert.equal(yield* Effect.promise(() => downloaded.text()), contents["a.md"]);
      }

      assert.equal((yield* dashboard("LibraryItem", { item: hidden.item })).folder, folder);
      assert.equal(
        (yield* Effect.flip(limited.client("LibraryItem", { item: hidden.item })))._tag,
        "LibraryItemMissing",
      );
    }),
  ),
);
