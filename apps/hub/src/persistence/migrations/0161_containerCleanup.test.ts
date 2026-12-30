import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { listGrants } from "../../client/clientGrants.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0161_containerCleanup",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,settings_write,history_read,containers_read,container_control)
      values (${randomUUID()},${owner},${randomUUID()},'edit','Workshop',true,true,true,true)`;
  }),
);

test(
  "clients that control containers gain no Docker clean-up access",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.match(yield* listGrants(owner), [
        {
          access: "edit",
          historyRead: true,
          containersRead: true,
          containerControl: true,
          containerCleanup: false,
        },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
