import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { listGrants } from "../../client/clientGrants.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const client = randomUUID();

const upgrade = upgradedTestDatabase(
  "0115_approvalRequests",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,fleet_actions)
      values (${client},${owner},${randomUUID()},'read','Workshop',true)`;
  }),
);

test(
  "an existing client keeps its access and can leave a request, which goes when it's revoked",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.match(yield* listGrants(owner), [{ id: client, fleetActions: true }]);
      yield* sql`insert into approval_requests
          (id,owner,client,action,target,name,input_json,seen_json,asked_revision,expires_at)
        values (${randomUUID()},${owner},${client},'Discard','barn','orchard','{}','[]','first',now())`;
      yield* sql`delete from project_grants`;
      assert.deepEqual(yield* sql`select 1 from approval_requests`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
