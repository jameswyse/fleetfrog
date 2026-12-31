import { randomUUID } from "node:crypto";
import { ZipBuffer } from "node:zlib";

import { Array, Effect, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { assert, test } from "ubqtest";

import { LibrarySaving } from "@fleetfrog/protocol/library/libraryChanges";
import {
  libraryFileAddress,
  libraryFolderAddress,
  libraryPreviewAddress,
} from "@fleetfrog/protocol/library/libraryItem";
import { SavedPage } from "@fleetfrog/protocol/library/savedPage";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connect, reply as answerOf } from "../client/testMcpClient.ts";
import { describe, librarySetup, type Contents } from "./testLibrary.ts";

import type { OrganizeStep, SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";

const decodeSaving = Schema.decodeUnknownEffect(LibrarySaving);
const decodePage = Schema.decodeUnknownEffect(SavedPage);

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

const pond = {
  "index.html": '<link rel="stylesheet" href="css/site.css"><h1>Pond</h1>',
  "css/site.css": "h1 { color: green }",
};

const setup = Effect.gen(function* () {
  const library = yield* librarySetup;
  const { editor, dashboard, request, owner } = library;

  const saveFiles = Effect.fnUntraced(function* (
    contents: Contents,
    options: Omit<SaveToLibrary, "files" | "save">,
    replaced: Readonly<Record<string, { readonly id: string; readonly version: number }>> = {},
  ) {
    const [first, ...rest] = Array.map(describe(contents), (file) => {
      const replaces = replaced[file.path];

      return { ...file, ...(replaces && { replaces }) };
    });

    let reply = yield* editor.client("SaveToLibrary", {
      save: randomUUID(),
      files: [first, ...rest],
      ...options,
    });

    if (reply._tag === "Uploading") {
      const { address, waiting } = reply;

      for (const path of waiting) {
        const response = yield* request(`${address}/${path}`, {
          method: "PUT",
          body: contents[path] ?? null,
        });

        reply = yield* decodeSaving(yield* Effect.promise(() => response.json()));
      }
    }

    assert(reply._tag === "Saved");

    return reply;
  });

  const openPage = Effect.fnUntraced(function* (item: string, path: string) {
    const response = yield* request(`${libraryFileAddress(item, 1, path)}?page`, {
      headers: { cookie: owner, "sec-fetch-dest": "empty" },
    });

    const page = yield* decodePage(yield* Effect.promise(() => response.json()));
    assert(page._tag === "Page");

    return page.address;
  });

  const status = (address: string, headers: Record<string, string> = {}) =>
    request(address, { headers }).pipe(Effect.map((response) => response.status));

  const organize = (...steps: readonly [OrganizeStep, ...OrganizeStep[]]) =>
    dashboard("OrganizeLibrary", { change: randomUUID(), steps });

  return { ...library, saveFiles, openPage, status, organize };
});

test(
  "addresses to a folder's files work while it's kept together and the client can still open it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, openPage, status, organize, create, grant, owner, project } = yield* setup;

      const { folder } = yield* saveFiles(pond, {
        into: { create: { name: "Pond site", in: { project } } },
        keepTogether: true,
      });

      assert(folder);
      const { id } = folder;
      const limited = yield* grant(owner, "read", [project]);
      const { address } = yield* limited.client("DownloadFromLibrary", { item: id, version: 1 });
      const page = yield* openPage(id, "index.html");
      const zip = libraryFolderAddress(id, 1);

      const forLimited = Effect.all([
        status(`${address}/css/site.css`),
        status(zip, { authorization: `Bearer ${limited.env.FLEETFROG_TOKEN}` }),
      ]);

      const forOwner = Effect.all([
        status(page, { "sec-fetch-dest": "iframe" }),
        status(page.replace("index.html", "css/site.css"), { "sec-fetch-dest": "style" }),
        status(zip, { cookie: owner }),
      ]);

      assert.deepEqual(yield* forLimited, [200, 200]);
      assert.deepEqual(yield* forOwner, [200, 200, 200]);

      yield* organize({ _tag: "SetFolder", id, keepTogether: false });
      assert.deepEqual(yield* forLimited, [404, 404]);
      assert.deepEqual(yield* forOwner, [404, 404, 404]);

      yield* organize({ _tag: "SetFolder", id, keepTogether: true });
      assert.deepEqual(yield* forLimited, [200, 200]);

      const elsewhere = randomUUID();
      yield* create(elsewhere);
      yield* organize({ _tag: "Move", id, to: { project: elsewhere } });
      assert.deepEqual(yield* forLimited, [404, 404]);
      assert.deepEqual(yield* forOwner, [200, 200, 200]);

      yield* organize({ _tag: "Trash", id });
      assert.deepEqual(yield* forLimited, [404, 404]);
    }),
  ),
);

test(
  "a limited client finds nothing through a folder's old save once it's been thrown away",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, openPage, request, organize, dashboard, ...library } = yield* setup;
      const { grant, owner, project, reader, sql, libraryUpkeep } = library;

      const contents = {
        "index.html": "Home",
        "dropped.html": "Dropped",
        "replaced.html": "First draft",
        "binned.html": "Binned",
        "expired.html": "Expired",
      };

      const { folder, files } = yield* saveFiles(contents, {
        into: { create: { name: "Pond site", in: { project } } },
        keepTogether: true,
      });

      assert(folder);
      const { id } = folder;
      const version = { item: id, version: 1 };
      const image = { mediaType: "image/png", data: png } as const;
      yield* dashboard("SaveLibraryPreview", { ...version, image });
      const [, dropped, replaced, binned, expired] = files;
      assert(dropped && replaced && binned && expired);

      const limited = yield* grant(owner, "read", [project]);
      const token = { authorization: `Bearer ${limited.env.FLEETFROG_TOKEN}` };

      const reading = (client: typeof limited.client, headers: Record<string, string>) =>
        Effect.gen(function* () {
          const { address } = yield* reader.client("DownloadFromLibrary", version);
          const own = yield* limited.client("DownloadFromLibrary", version);
          const signed = headers === token ? own.address : address;
          const { shown, entry } = yield* client("OpenFromLibrary", { id, version: 1 });
          const older = yield* client("LibraryItem", version);

          const zip = yield* request(libraryFolderAddress(id, 1), { headers });
          const zipped = new ZipBuffer(yield* Effect.promise(() => zip.arrayBuffer()));
          const preview = yield* request(libraryPreviewAddress(id, 1), { headers });

          const each = yield* Effect.forEach(Object.entries(contents), ([path, content]) =>
            Effect.gen(function* () {
              const text = yield* client("ReadLibraryFile", { ...version, path }).pipe(
                Effect.map((page) => page?._tag === "Text" && page.text === content),
                Effect.catchTag("LibraryFileMissing", () => Effect.succeed(false)),
              );

              const byChecksum = yield* client("SearchLibrary", {
                sha256: describe({ [path]: content })[0].sha256,
              });

              const opened = yield* Effect.forEach(
                [libraryFileAddress(id, 1, path), `${signed}/${path}`],
                (from) => request(from, { headers }).pipe(Effect.map(({ status }) => status)),
              );

              return [path, text, byChecksum.entries.map((found) => found.id), ...opened];
            }),
          );

          return {
            entry: entry.id,
            each,
            shown: shown?.files.map(({ path }) => path),
            lead: shown?.lead,
            hasPreview: [shown?.preview, preview.status],
            older: older.shown.files.map(({ path }) => path),
            totals: older.versions.find((listed) => listed.version === 1)?.files,
            zipped: [...zipped.keys()].map((name) => name.replace(/^[^/]+[/]/u, "")),
          };
        });

      const everything = (paths: string[]) => ({
        entry: id,
        each: Object.keys(contents).map((path) =>
          paths.includes(path) ? [path, true, [id], 200, 200] : [path, false, [], 404, 404],
        ),
        shown: paths,
        lead: "index.html",
        hasPreview: paths.length === files.length ? [true, 200] : [false, 404],
        older: paths,
        totals: paths.length,
        zipped: paths,
      });

      const all = Object.keys(contents);
      assert.deepEqual(yield* reading(limited.client, token), everything(all));

      const page = yield* openPage(id, "binned.html");

      yield* organize({ _tag: "Trash", id: expired.id });
      yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
      yield* libraryUpkeep.sweep;
      yield* saveFiles(
        { "replaced.html": "Second draft" },
        { into: { folder: id }, remove: [dropped.id] },
        { "replaced.html": { id: replaced.id, version: 1 } },
      );
      assert.deepEqual(
        yield* reading(limited.client, token),
        everything(all.filter((path) => path !== "expired.html")),
      );

      yield* organize(
        { _tag: "Trash", id: replaced.id, version: 1 },
        { _tag: "Trash", id: binned.id },
      );
      assert.deepEqual(
        yield* reading(limited.client, token),
        everything(["index.html", "dropped.html"]),
      );
      assert.deepEqual(
        yield* reading(reader.client, {
          authorization: `Bearer ${reader.env.FLEETFROG_TOKEN}`,
        }),
        everything(all),
      );
      assert.equal((yield* request(page, { headers: { "sec-fetch-dest": "iframe" } })).status, 200);
    }),
  ),
);

test(
  "an address to one file serves only that file, whatever path follows it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, openPage, request, download, project } = yield* setup;
      const { files } = yield* saveFiles(pond, { into: { project } });
      const [index] = files;
      assert(index);

      const page = yield* openPage(index.id, "index.html");

      for (const path of ["index.html", "css/site.css", "site.css", "..%2Fsite.css"]) {
        const response = yield* request(page.replace("index.html", path), {
          headers: { "sec-fetch-dest": "empty" },
        });

        assert.equal(yield* Effect.promise(() => response.text()), pond["index.html"]);
      }

      const file = yield* download({ item: index.id, version: 1 }, "css/site.css");
      assert.equal(yield* Effect.promise(() => file.text()), pond["index.html"]);
      assert.match(file.headers.get("content-disposition") ?? "", /filename="index\.html"/u);
      assert.equal((yield* download({ item: index.id, version: 2 }, "index.html")).status, 404);
    }),
  ),
);

test(
  "the dashboard and editors change the Library, and a refusal says which file is in the way",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard, editor, reader, project } = yield* setup;
      const { files } = yield* saveFiles({ "Beds.md": "Beds" }, { into: { project } });
      const [beds] = files;
      assert(beds);

      const taken = yield* Effect.flip(saveFiles({ "beds.md": "Other" }, { into: { project } }));
      assert.match(taken, {
        _tag: "LibraryRefused",
        reason: { _tag: "NameTaken", id: beds.id, name: "Beds.md", version: 1 },
      });

      const rename = [{ _tag: "Rename", id: beds.id, name: "Garden beds.md" }] as const;
      const change = randomUUID();

      const denied = yield* Effect.flip(
        reader.client("OrganizeLibrary", { change, steps: rename }),
      );

      assert.equal(denied._tag, "Denied");

      yield* editor.client("OrganizeLibrary", { change, steps: rename });
      const inProject = { in: { project }, sort: { by: "name", descending: false } } as const;
      assert.match(yield* reader.client("LibraryFolder", inProject), {
        entries: [{ id: beds.id, name: "Garden beds.md" }],
      });

      yield* dashboard("UndoInLibrary", { change: randomUUID(), undo: change });
      assert.match(yield* reader.client("LibraryFolder", inProject), {
        entries: [{ id: beds.id, name: "Beds.md" }],
      });

      const plans = randomUUID();
      yield* organize(
        { _tag: "CreateFolder", id: plans, name: "Plans", in: null },
        { _tag: "Move", id: beds.id, to: { folder: plans } },
        { _tag: "Trash", id: plans },
      );
      assert.match(yield* dashboard("LibraryTrash", {}), [
        {
          item: plans,
          title: "Plans",
          path: [],
          size: 4,
          folder: { keepTogether: false, files: 1 },
        },
      ]);
      yield* dashboard("RestoreToLibrary", { item: plans, version: null });
      assert.match(
        yield* dashboard("LibraryFolder", {
          in: { folder: plans },
          sort: { by: "name", descending: false },
        }),
        { entries: [{ id: beds.id }] },
      );
    }),
  ),
);

test(
  "calls from 1.6 clients answer with the whole path of a long nested folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, editor, project } = yield* setup;

      const names = ["Spring", "Summer", "Autumn"].map(
        (season) => `${season} ${"beds ".repeat(8)}end`,
      );

      const [outer, middle, inner] = [randomUUID(), randomUUID(), randomUUID()];

      yield* organize(
        { _tag: "CreateFolder", id: outer, name: names[0] ?? "", in: { project } },
        { _tag: "CreateFolder", id: middle, name: names[1] ?? "", in: { folder: outer } },
        { _tag: "CreateFolder", id: inner, name: names[2] ?? "", in: { folder: middle } },
      );

      const { files } = yield* saveFiles({ "Beds.md": "Beds" }, { into: { folder: inner } });
      const [beds] = files;
      assert(beds);
      const folder = names.join("/");

      const listed = yield* editor.client("LibraryItems", {
        folders: [folder],
        sort: { by: "saved", descending: true },
      });

      assert.match(listed, { items: [{ item: beds.id, folder }] });
      assert.match(yield* editor.client("LibraryItem", { item: beds.id }), { folder });

      const { call, callTool, tools } = yield* connect(editor.env);
      assert.match(answerOf(yield* call("projects-show", { project })), {
        libraryFolders: [folder],
      });

      const { files: others } = yield* saveFiles({ "Pond.md": "Pond" }, { into: { project } });
      const [moved] = others;
      assert(moved);
      assert(!tools.some(({ name }) => name === "library-edit"));
      const edit = new McpSchema.Tool({ name: "library-edit", inputSchema: { type: "object" } });
      const result = yield* callTool({ tool: edit, arguments: { item: moved.id, folder } });
      assert.match(answerOf(result), { folder });

      const searched = yield* call("library-search", { project, folder });
      assert.match(answerOf(searched), { items: [{ folder }, { folder }] });
    }),
  ),
);

test(
  "a limited client loses an old save's preview when any file it shows leaves its projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, status, organize, dashboard, create, grant, owner, project } =
        yield* setup;

      const contents = { "a.css": "a { color: red }", "index.html": "<h1>Pond</h1>", "z.css": "z" };

      const { folder, files } = yield* saveFiles(contents, {
        into: { create: { name: "Pond site", in: { project } } },
        keepTogether: true,
      });

      const [css, main] = files;
      assert(folder && css && main);
      const { id: item } = folder;
      const image = { mediaType: "image/png", data: png } as const;
      yield* dashboard("SaveLibraryPreview", { item, version: 1, image });
      const elsewhere = randomUUID();
      yield* create(elsewhere);
      const limited = yield* grant(owner, "read", [project]);

      const seen = Effect.all({
        preview: status(libraryPreviewAddress(item, 1), {
          authorization: `Bearer ${limited.env.FLEETFROG_TOKEN}`,
        }),
        shown: limited
          .client("LibraryItem", { item, version: 1 })
          .pipe(Effect.map(({ shown: { lead, preview } }) => [lead.path, preview])),
      });

      assert.deepEqual(yield* seen, { preview: 200, shown: ["index.html", true] });
      yield* organize({ _tag: "Move", id: css.id, to: { project: elsewhere } });
      assert.deepEqual(yield* seen, { preview: 404, shown: ["index.html", false] });
      yield* organize({ _tag: "Move", id: main.id, to: { project: elsewhere } });
      assert.deepEqual(yield* seen, { preview: 404, shown: ["z.css", false] });

      const version = { id: item, version: 1 };
      assert.equal((yield* dashboard("OpenFromLibrary", version)).shown?.lead, "index.html");
      const { call } = yield* connect(limited.env);
      const legacy = answerOf(yield* call("library-show", { item, version: 1 }));
      assert.match(legacy, { file: { path: "z.css" } });
      const visible = answerOf(yield* call("library-show", version));
      assert.match(visible, { fileCount: 1, files: [{ path: "z.css" }], folder: { files: 1 } });
      assert(!("startPage" in visible));
      assert(!("kind" in visible));
      assert(!("reason" in visible));
      assert(!("file" in visible));
      assert(!JSON.stringify(visible).includes("index.html"));
      assert(!JSON.stringify(visible).includes(main.id));
      const requested = answerOf(yield* call("library-show", { ...version, path: "z.css" }));
      assert.match(requested, { file: { path: "z.css" } });
    }),
  ),
);

test(
  "a folder pages through pins before other folders and files in either sort direction",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard } = yield* setup;

      const [outer, pinnedFolder, ordinaryFolder, bundle] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];

      const place = { folder: outer };

      yield* organize(
        { _tag: "CreateFolder", id: outer, name: "Workshop", in: null },
        { _tag: "CreateFolder", id: pinnedFolder, name: "Parts", in: place },
        { _tag: "CreateFolder", id: ordinaryFolder, name: "Drawings", in: place },
        {
          _tag: "CreateFolder",
          id: bundle,
          name: "Workshop bundle",
          in: place,
          keepTogether: true,
        },
        { _tag: "Pin", id: pinnedFolder, pinned: true },
      );

      for (const [name, pinned] of [
        ["Checklist.md", true],
        ["Stock.md", false],
      ] as const) {
        const {
          files: [file],
        } = yield* saveFiles({ [name]: name }, { into: place });

        assert(file);

        if (pinned) {
          yield* organize({ _tag: "Pin", id: file.id, pinned: true });
        }
      }

      for (const descending of [false, true]) {
        const args = { in: place, limit: 1, sort: { by: "name", descending } } as const;
        const all: string[] = [];
        let page = yield* dashboard("LibraryFolder", args);

        all.push(...page.entries.map(({ name }) => name));

        while (page.next) {
          page = yield* dashboard("LibraryFolder", { ...args, after: page.next });
          all.push(...page.entries.map(({ name }) => name));
        }

        assert.deepEqual(all, [
          ...(descending ? ["Parts", "Checklist.md"] : ["Checklist.md", "Parts"]),
          ...(descending ? ["Workshop bundle", "Drawings"] : ["Drawings", "Workshop bundle"]),
          "Stock.md",
        ]);
      }

      const grid = {
        in: place,
        sort: { by: "name", descending: false },
        keptTogetherAsFiles: true,
        limit: 4,
      } as const;

      const first = yield* dashboard("LibraryFolder", grid);

      assert.deepEqual(
        first.entries.map(({ name }) => name),
        ["Checklist.md", "Parts", "Drawings", "Stock.md"],
      );
      assert(first.next);
      const last = yield* dashboard("LibraryFolder", { ...grid, after: first.next });

      assert.deepEqual(
        last.entries.map(({ name }) => name),
        ["Workshop bundle"],
      );
    }),
  ),
);

test(
  "the top level lists folders like any other, and the Trash says where a folder was",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard, grant, owner, project } = yield* setup;
      const sort = { by: "name", descending: false } as const;
      yield* saveFiles({ "Beds.md": "Beds" }, { into: { project } });

      const { folder: site } = yield* saveFiles(pond, {
        into: { create: { name: "Pond site", in: null } },
        agreed: true,
      });

      assert(site);
      const [plans, old] = [randomUUID(), randomUUID()];
      yield* organize(
        { _tag: "CreateFolder", id: plans, name: "Plans", in: null },
        { _tag: "CreateFolder", id: old, name: "Old", in: { folder: plans } },
        { _tag: "Archive", id: plans },
      );

      const top = yield* dashboard("LibraryFolder", { sort });
      assert.match(top, { folder: null, archived: 1, next: null });
      assert.deepEqual(
        top.entries.map(({ name, contents }) => [name, contents?.version]),
        [
          ["Orchard", undefined],
          ["Pond site", 1],
        ],
      );

      const first = yield* dashboard("LibraryFolder", { sort, limit: 1 });
      assert(first.next);
      assert.match(yield* dashboard("LibraryFolder", { sort, after: first.next }), {
        entries: [{ id: site.id }],
        next: null,
      });
      assert.match(yield* dashboard("LibraryFolder", { sort, archived: true }), {
        entries: [{ id: plans }],
      });

      const limited = yield* grant(owner, "read", [project]);
      const seen = yield* limited.client("LibraryFolder", { sort });
      assert.deepEqual(
        seen.entries.map(({ name }) => name),
        ["Orchard"],
      );

      yield* organize({ _tag: "Unarchive", id: plans });
      yield* organize({ _tag: "Trash", id: old });
      assert.match(yield* dashboard("LibraryTrash", {}), [{ item: old, path: ["Plans"] }]);
    }),
  ),
);

test(
  "putting a folder's version in the Trash never shows a client a version saved in another project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard, create, grant, owner, project } = yield* setup;

      const { folder, files } = yield* saveFiles(pond, {
        into: { create: { name: "Pond site", in: { project } } },
        keepTogether: true,
      });

      const index = files.find(({ name }) => name === "index.html");
      assert(folder && index);
      const elsewhere = randomUUID();
      yield* create(elsewhere);
      const limited = yield* grant(owner, "read", [project]);
      const { id } = index;
      yield* organize({ _tag: "Move", id, to: { project: elsewhere } });
      yield* saveFiles({ "index.html": "Private" }, {}, { "index.html": { id, version: 1 } });
      yield* organize({ _tag: "Trash", id });
      yield* dashboard("TrashFromLibrary", { item: folder.id, version: 2 });

      const read = (item: string, version: number) =>
        limited.client("ReadLibraryFile", { item, version, path: "index.html" });

      assert.equal((yield* Effect.flip(read(id, 2)))._tag, "LibraryFileMissing");
      assert.match(yield* read(folder.id, 3), { text: pond["index.html"] });
      assert.deepEqual((yield* limited.client("SearchLibrary", { text: "Private" })).entries, []);
    }),
  ),
);

test(
  "1.6 saves, moves, reads and lists prefer a nested path over a flat folder with a dash",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, organize, editor, project } = yield* setup;
      const outer = randomUUID();
      yield* organize(
        { _tag: "CreateFolder", id: randomUUID(), name: "Photos-2026", in: { project } },
        { _tag: "CreateFolder", id: outer, name: "Photos", in: { project } },
        { _tag: "CreateFolder", id: randomUUID(), name: "2026", in: { folder: outer } },
      );
      const folder = "Photos/2026";

      const first = yield* save(
        { "a.md": "A" },
        { to: { _tag: "New", title: "A", project, folder } },
      );

      const second = yield* save({ "b.md": "B" }, { to: { _tag: "New", title: "B", project } });
      yield* editor.client("EditLibraryItem", { item: second.item, folder });

      for (const { item } of [first, second]) {
        assert.match(yield* editor.client("LibraryItem", { item }), { folder });
      }

      const listed = yield* editor.client("LibraryItems", {
        folders: [folder],
        sort: { by: "saved", descending: true },
      });

      assert.deepEqual(
        listed.items.map(({ item }) => item).toSorted(),
        [first.item, second.item].toSorted(),
      );
    }),
  ),
);

test(
  "changing, clearing and undoing the start page preserves each earlier website",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, organize, dashboard, project } = yield* setup;

      const { item: id } = yield* save(
        { "guide.md": "Guide", "home.html": "Home", "map.html": "Map" },
        { to: { _tag: "New", title: "Site", project }, kind: "website" },
      );

      const { entries } = yield* dashboard("LibraryFolder", {
        in: { folder: id },
        sort: { by: "name", descending: false },
      });

      const map = entries.find(({ name }) => name === "map.html");
      assert(map);

      const check = Effect.fnUntraced(function* (path: string, version?: number) {
        const requested = version === undefined ? {} : { version };
        assert.match(yield* dashboard("OpenFromLibrary", { id, ...requested }), {
          shown: { lead: path },
        });
        const opened = yield* dashboard("LibraryItem", { item: id, ...requested });
        assert.equal(opened.shown.lead.path, path);
        assert.equal(
          opened.shown.files.find((file) => file.path === "map.html" || file.path === "plan.html")
            ?.id,
          map.id,
        );
        assert.equal(
          opened.versions.find((v) => v.version === opened.shown.version)?.kind,
          "website",
        );
      });

      yield* organize({ _tag: "SetFolder", id, opensTo: map.id });
      yield* check("map.html");
      const { change } = yield* organize({ _tag: "SetFolder", id, opensTo: null });
      yield* check("home.html");
      yield* dashboard("UndoInLibrary", { change: randomUUID(), undo: change });
      yield* check("map.html");
      yield* check("home.html", 1);
      yield* check("map.html", 2);
      yield* check("home.html", 3);
      yield* organize(
        { _tag: "Rename", id: map.id, name: "plan.html" },
        { _tag: "SetFolder", id, opensTo: null },
      );
      yield* check("home.html");
      yield* check("map.html", 4);
    }),
  ),
);

test(
  "Trash warns only when erasure removes files from surviving folder versions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard, project } = yield* setup;

      const { folder, files } = yield* saveFiles(
        { ...pond, "map.html": "Map" },
        {
          into: { create: { name: "Site", in: { project } } },
          keepTogether: true,
        },
      );

      const [home, css] = files;
      assert(folder && home && css);
      const plans = randomUUID();
      const styles = randomUUID();
      yield* organize(
        { _tag: "CreateFolder", id: plans, name: "Plans", in: { project } },
        { _tag: "CreateFolder", id: styles, name: "Styles", in: { folder: plans } },
        { _tag: "Move", id: css.id, to: { folder: styles } },
        { _tag: "Move", id: home.id, to: { project } },
      );
      yield* saveFiles({ "index.html": "New" }, {}, { "index.html": { id: home.id, version: 1 } });
      yield* saveFiles(
        { "index.html": "Latest" },
        {},
        { "index.html": { id: home.id, version: 2 } },
      );
      yield* organize(
        { _tag: "Trash", id: plans },
        { _tag: "Trash", id: home.id, version: 1 },
        { _tag: "Trash", id: home.id, version: 2 },
        { _tag: "Trash", id: folder.id },
      );
      const trash = yield* dashboard("LibraryTrash", {});

      const entry = (item: string, version: number | null = null) =>
        trash.find((row) => row.item === item && row.version === version);

      assert.match(entry(plans), { usedByOtherVersions: true });
      assert.match(entry(home.id, 1), { usedByOtherVersions: true });
      assert.match(entry(home.id, 2), { usedByOtherVersions: false });
      assert.match(entry(folder.id), { usedByOtherVersions: false });
    }),
  ),
);

for (const revert of ["RestoreVersion", "TrashFromLibrary"] as const) {
  test(
    `${revert} restores the previous website's opening page in both read APIs`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { saveFiles, organize, dashboard, project } = yield* setup;

        const { folder, files } = yield* saveFiles(
          { "index.html": "Home", "second.html": "Second" },
          { into: { create: { name: "Site", in: { project } } }, keepTogether: true },
        );

        const [, second] = files;
        assert(folder && second);
        const { id } = folder;
        yield* organize({ _tag: "SetFolder", id, opensTo: second.id });

        if (revert === "RestoreVersion") {
          yield* organize({ _tag: "RestoreVersion", id, version: 1 });
        } else {
          yield* dashboard("TrashFromLibrary", { item: id, version: 2 });
        }

        assert.match(yield* dashboard("OpenFromLibrary", { id }), {
          shown: { version: 3, lead: "index.html" },
        });
        const opened = yield* dashboard("LibraryItem", { item: id });
        assert.equal(opened.shown.lead.path, "index.html");
      }),
    ),
  );
}

test(
  "restoring a website opens the restored copy of a page that moved away",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, organize, dashboard, project } = yield* setup;

      const { folder, files } = yield* saveFiles(
        { "index.html": "Home", "second.html": "Second" },
        {
          into: { create: { name: "Site", in: { project } } },
          keepTogether: true,
          opensTo: "second.html",
        },
      );

      const [home, second] = files;
      assert(folder && home && second);
      const { id } = folder;
      yield* organize(
        { _tag: "SetFolder", id, opensTo: home.id },
        { _tag: "Move", id: second.id, to: { project } },
      );
      yield* organize({ _tag: "RestoreVersion", id, version: 1 });

      const { entry, shown } = yield* dashboard("OpenFromLibrary", { id });
      const copy = shown?.files.find(({ path }) => path === "second.html");
      assert(copy?.id && copy.id !== second.id);
      assert.equal(entry.folder?.opensTo, copy.id);
      assert.equal(shown?.lead, "second.html");
    }),
  ),
);
