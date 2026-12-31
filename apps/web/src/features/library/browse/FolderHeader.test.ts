import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { itemId } from "../testLibrary.ts";
import { FolderHeader } from "./FolderHeader.ts";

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
  "folder previews offer Download only while the folder is current",
  testEffect(() =>
    Effect.gen(function* () {
      const props = {
        entry,
        preview: true,
        trashed: false,
        file: null,
        draft: null,
        download: "/library-files/landing/1/index.html?download",
      };

      const download = HtmlLocator.role("link", { name: "Download" });
      const current = yield* HtmlPlay.make(FolderHeader, props);
      const trashed = yield* HtmlPlay.make(FolderHeader, { ...props, trashed: true });

      assert.equal(current.root.get(download).attrs?.href, `/library-files/${entry.id}/latest`);
      assert.equal(trashed.root.all(download).length, 0);

      const archived = yield* HtmlPlay.make(FolderHeader, {
        ...props,
        entry: {
          ...entry,
          archived: { at: "2026-01-02T00:00:00Z", reason: null, replacement: null },
        },
      });

      assert.equal(archived.root.all(download).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
