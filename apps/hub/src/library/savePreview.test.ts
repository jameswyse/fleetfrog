import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseFromLibrary } from "./eraseItems.ts";
import { savePreview } from "./savePreview.ts";
import { newFolder, organize, save, treeLibrary } from "./testTree.ts";

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

test(
  "a picture that arrives after a file it shows was deleted for good is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const site = yield* newFolder("Site", { keepTogether: true });

      const { files } = yield* save(
        { "index.html": "<img>", "pond.svg": "<svg/>" },
        { into: { folder: site } },
      );

      const photo = files.find(({ name }) => name === "pond.svg");
      assert(photo);
      yield* organize({ _tag: "Trash", id: photo.id });
      yield* eraseFromLibrary({ item: photo.id, version: null });
      const image = { mediaType: "image/png", data: png } as const;
      const late = yield* Effect.flip(savePreview({ item: site, version: 1, image }));
      assert.equal(late._tag, "LibraryPreviewRefused");
      yield* savePreview({ item: site, version: 2, image });
    }).pipe(Effect.provide(treeLibrary)),
  ),
);
