import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { LibrarySaving } from "@fleetfrog/protocol/library/libraryChanges";
import {
  libraryFileAddress,
  libraryFolderAddress,
  libraryPreviewAddress,
} from "@fleetfrog/protocol/library/libraryItem";
import { SavedPage } from "@fleetfrog/protocol/library/savedPage";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { describe, librarySetup, type Contents } from "./testLibrary.ts";

import type { OrganizeStep, SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";

const decodeSaving = Schema.decodeUnknownEffect(LibrarySaving);
const decodePage = Schema.decodeUnknownEffect(SavedPage);

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

const site = {
  "index.html": '<link rel="stylesheet" href="css/site.css"><h1>Pond</h1>',
  "css/site.css": "h1 { color: green }",
};

const setup = Effect.gen(function* () {
  const library = yield* librarySetup;
  const { editor, dashboard, request, owner } = library;

  const saveFiles = Effect.fnUntraced(function* (
    contents: Contents,
    options: Omit<SaveToLibrary, "files" | "save">,
  ) {
    const [first, ...rest] = describe(contents);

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

      const { folder } = yield* saveFiles(site, {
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
  "an address to one file serves only that file, whatever path follows it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveFiles, openPage, request, download, project } = yield* setup;
      const { files } = yield* saveFiles(site, { into: { project } });
      const [index] = files;
      assert(index);

      const page = yield* openPage(index.id, "index.html");

      for (const path of ["index.html", "css/site.css", "site.css", "..%2Fsite.css"]) {
        const response = yield* request(page.replace("index.html", path), {
          headers: { "sec-fetch-dest": "empty" },
        });

        assert.equal(yield* Effect.promise(() => response.text()), site["index.html"]);
      }

      const file = yield* download({ item: index.id, version: 1 }, "css/site.css");
      assert.equal(yield* Effect.promise(() => file.text()), site["index.html"]);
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
        { item: plans, title: "Plans", size: 4, folder: { keepTogether: false, files: 1 } },
      ]);
    }),
  ),
);

test(
  "a limited client loses an old save's preview and main file when that file leaves its projects",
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
      assert.deepEqual(yield* seen, { preview: 200, shown: ["index.html", true] });
      yield* organize({ _tag: "Move", id: main.id, to: { project: elsewhere } });
      assert.deepEqual(yield* seen, { preview: 404, shown: ["z.css", false] });
    }),
  ),
);
