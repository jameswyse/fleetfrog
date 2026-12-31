import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { freeName, nameFromTitle, nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { findRecorded, openTree } from "./libraryTree.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const keepProjectFolder = Effect.fn("Library.keepProjectFolder")(function* (
  owner: UserId,
  project: string,
  projectName: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const tree = yield* openTree(owner);
  const folder = tree.children(null).find((item) => item.project === project);

  if (!folder) {
    return;
  }

  const [used] = yield* sql`select 1 from library_items where parent_id=${folder.id} limit 1`;

  const recorded = yield* findRecorded([folder.id]);

  if (!used && !recorded.has(folder.id) && folder.description === null) {
    yield* sql`delete from library_items where id=${folder.id}`;

    return;
  }

  const name = freeName(nameFromTitle(projectName, null), {
    taken: yield* tree.takenIn(null),
    folder: true,
  });

  yield* sql`update library_items set project_id=null,name=${name},name_key=${nameKey(name)}
    where id=${folder.id}`;
});
