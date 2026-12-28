import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { authenticateClient } from "../../client/clientAuthenticationLive.ts";
import { hashGrant } from "../../client/clientGrants.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const resource = "https://hub.example.test/mcp";

const clients = ["Claude Code", "Codex", "Executor", "FleetFrog CLI", "Manual"].map((name) => ({
  id: randomUUID(),
  token: randomUUID(),
  name,
}));

const upgrade = upgradedTestDatabase(
  "0134_oauthTokens",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',now())`;

    for (const { id, token, name } of clients) {
      const manual = name === "Manual";
      yield* sql`insert into project_grants(id,owner,token_hash,access,label,resource,signed_in_through,signed_in_at)
        values (${id},${owner},${hashGrant(token)},'read',${name},${manual ? null : resource},
          ${manual ? null : "localhost"},${manual ? null : "2026-01-01T00:00:00Z"})`;
    }
  }),
);

test(
  "upgrading preserves existing browser sign-ins and manual tokens with their original audiences",
  liveEffect(() =>
    Effect.gen(function* () {
      for (const { id, token, name } of clients) {
        const use = (at: string | null) => authenticateClient(`Bearer ${token}`, at);
        assert.match(yield* use(resource), { owner, id });

        if (name === "Manual") {
          assert.match(yield* use(null), { owner, id });
        } else {
          assert.equal((yield* Effect.flip(use(null)))._tag, "Denied");
        }
      }
    }).pipe(Effect.provide(upgrade)),
  ),
);
