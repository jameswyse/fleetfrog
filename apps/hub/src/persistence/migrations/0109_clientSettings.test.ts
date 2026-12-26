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
  "0109_clientSettings",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,history_read)
      values (${randomUUID()},${owner},${randomUUID()},'edit','Workshop',true)`;
    yield* sql`insert into client_sign_ins(code_hash,owner,grant_id,client_id,redirect_uri,resource,code_challenge,label,access,history_read,expires_at)
      values (${randomUUID()},${owner},${randomUUID()},'client','https://example.test','https://example.test/mcp',${randomUUID()},'Workshop','edit',true,now())`;
  }),
);

test(
  "existing editors and pending sign-ins gain no settings access",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.match(yield* listGrants(owner), [
        { access: "edit", historyRead: true, settingsWrite: false },
      ]);
      assert.match(yield* sql`select settings_write from client_sign_ins`, [
        { settings_write: false },
      ]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
