import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const upgrade = upgradedTestDatabase(
  "0003_history",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
    values ('owner','owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access)
    values ('reader','owner','reader-hash','read'), ('editor','owner','editor-hash','edit')`;
  }),
);

test(
  "existing grants retain project access without gaining history access",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const grants =
        yield* sql`select id, owner, token_hash, access, history_read from project_grants order by id`;

      assert.deepEqual(grants, [
        {
          id: "editor",
          owner: "owner",
          token_hash: "editor-hash",
          access: "edit",
          history_read: false,
        },
        {
          id: "reader",
          owner: "owner",
          token_hash: "reader-hash",
          access: "read",
          history_read: false,
        },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
