import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { authenticateClient } from "../../client/clientAuthenticationLive.ts";
import { hashGrant, listGrants } from "../../client/clientGrants.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const id = randomUUID();
const token = "a-copied-token";

const upgrade = upgradedTestDatabase(
  "0035_clientSignIns",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,history_read)
      values (${id},${owner},${hashGrant(token)},'edit','Workshop',true)`;
  }),
);

test(
  "an upgrade keeps copied tokens working at every address",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* listGrants(owner), [
        {
          id,
          label: "Workshop",
          access: "edit",
          historyRead: true,
          settingsWrite: false,
          containersRead: false,
          containerControl: false,
          containerCleanup: false,
          skillsEdit: false,
          fleetActions: false,
          revision: 1,
          projects: "all",
          signedIn: null,
          lastUsedAt: null,
        },
      ]);

      for (const resource of [null, "https://hub.example.test/mcp"]) {
        assert.match(yield* authenticateClient(`Bearer ${token}`, resource), { owner, id });
      }
    }).pipe(Effect.provide(upgrade)),
  ),
);
