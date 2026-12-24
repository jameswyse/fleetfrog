import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { librarySetup } from "../library/testLibrary.ts";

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
