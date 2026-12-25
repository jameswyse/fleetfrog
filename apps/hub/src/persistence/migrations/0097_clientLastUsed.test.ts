import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { authenticateClient } from "../../client/clientAuthenticationLive.ts";
import { hashGrant, listGrants } from "../../client/clientGrants.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const token = "a-copied-token";

const upgrade = upgradedTestDatabase(
  "0097_clientLastUsed",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,history_read)
      values (${randomUUID()},${owner},${hashGrant(token)},'read','Workshop',true)`;
  }),
);

test(
  "a client from before the upgrade has no last use until it connects again",
  liveEffect(() =>
    Effect.gen(function* () {
      const lastUse = listGrants(owner).pipe(Effect.map(([client]) => client?.lastUsedAt));
      const startedAt = DateTime.subtract(yield* DateTime.now, { minutes: 1 });

      assert.equal(yield* lastUse, null);
      yield* authenticateClient(`Bearer ${token}`, null);
      const at = yield* lastUse;
      assert(at && DateTime.isGreaterThan(at, startedAt));
    }).pipe(Effect.provide(upgrade)),
  ),
);
