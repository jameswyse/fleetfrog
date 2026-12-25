import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { librarySetup } from "../library/testLibrary.ts";

test(
  "an item that leaves the trash by itself, and a file that disappears, reach the owner's page",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, openPage, dashboard, save, libraryDirectory, libraryUpkeep, sql } =
        yield* librarySetup;

      yield* save({ "lid.md": "# Lid\n" });
      const expired = yield* save({ "hinge.md": "# Hinge\n" });
      yield* dashboard("TrashFromLibrary", { item: expired.item, version: null });
      yield* sql`update library_items set trashed_at=now()-interval '31 days'
        where trashed_at is not null`;
      const page = yield* openPage(owner);

      yield* page.hears("saves", libraryUpkeep.sweep);

      yield* Effect.promise(() =>
        fs
          .rm(path.join(libraryDirectory, "items"), { recursive: true })
          .then(() => fs.mkdir(path.join(libraryDirectory, "items"))),
      );
      yield* page.hears("saves", libraryUpkeep.checkFiles);
    }),
  ),
);

test(
  "what an agent saves reaches its owner's page, and nobody else's",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, owner, openPage, project, grant, save, signIn } = yield* librarySetup;
      const other = yield* signIn("other");
      const ownersPage = yield* openPage(owner);
      const othersPage = yield* openPage(other);

      yield* ownersPage.hears(
        "saves",
        editor.client("Record", {
          commandId: randomUUID(),
          projectId: project,
          kind: "decision",
          title: "Oak for the lids",
          explanation: "Pine warped in the damp.",
        }),
      );
      yield* ownersPage.hears("saves", save({ "lid.md": "# Lid\n" }));

      yield* othersPage.hears("clients", grant(other, "read"));
      assert.equal((yield* othersPage.heard).includes("saves"), false);
    }),
  ),
);
