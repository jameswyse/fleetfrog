import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { itemId, listing, savedFile, savedItem, testEntry } from "../testLibrary.ts";
import { FolderHeader, folderAncestors } from "./FolderHeader.ts";

const entry = {
  id: itemId(1),
  name: "Field plans",
  project: null,
  parent: null,
  path: [],
  description: null,
  pinned: false,
  changedAt: "2026-01-01T00:00:00Z",
  opened: null,
  folder: { keepTogether: true, opensTo: itemId(2), files: 1, archived: 0 },
  contents: null,
};

test(
  "folder previews download the current folder or an available archived version",
  testEffect(() =>
    Effect.gen(function* () {
      const props = {
        ancestors: folderAncestors(entry, null),
        entry,
        preview: true,
        trashed: false,
        canDownload: true,
        file: null,
        draft: null,
        download: "/library-files/landing/1/index.html?download",
      };

      const download = HtmlLocator.role("link", { name: "Download" });
      const current = yield* HtmlPlay.make(FolderHeader, props);

      const trashed = yield* HtmlPlay.make(FolderHeader, {
        ...props,
        trashed: true,
        canDownload: false,
      });

      assert.equal(current.root.get(download).attrs?.href, `/library-files/${entry.id}/latest`);
      assert.equal(trashed.root.all(download).length, 0);

      const archivedEntry = {
        ...entry,
        archived: { at: "2026-01-02T00:00:00Z", reason: null, replacement: null },
        contents: testEntry(
          listing(
            savedItem(1, {
              title: entry.name,
              kind: "website",
              files: [savedFile("index.html")],
            }),
          ),
        ).contents,
      };

      const archived = yield* HtmlPlay.make(FolderHeader, { ...props, entry: archivedEntry });

      assert.equal(archived.root.get(download).attrs?.href, `/library-files/${entry.id}/1`);
      assert(archivedEntry.contents);

      const missing = yield* HtmlPlay.make(FolderHeader, {
        ...props,
        entry: { ...archivedEntry, contents: { ...archivedEntry.contents, missing: true } },
      });

      assert.equal(missing.root.all(download).length, 0);

      const ordinary = yield* HtmlPlay.make(FolderHeader, {
        ...props,
        entry: {
          ...archivedEntry,
          folder: { ...entry.folder, keepTogether: false },
        },
      });

      assert.equal(ordinary.root.all(download).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
