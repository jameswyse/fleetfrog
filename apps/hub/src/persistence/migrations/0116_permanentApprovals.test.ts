import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { findRequest } from "../../approvals/approvalRequests.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const client = randomUUID();
const request = randomUUID();

const upgrade = upgradedTestDatabase(
  "0116_permanentApprovals",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,fleet_actions)
      values (${client},${owner},${randomUUID()},'read','Workshop',true)`;
    yield* sql`insert into approval_requests
        (id,owner,client,action,target,name,input_json,seen_json,asked_revision,expires_at)
      values (${request},${owner},${client},'Discard','barn','orchard','{}','["valves.ts"]','first',
        now()+'1 hour'::interval)`;
  }),
);

test(
  "a request from before the upgrade is still waiting after it",
  liveEffect(() =>
    findRequest(owner, request).pipe(
      Effect.map((found) =>
        assert.match(found, {
          action: "Discard",
          name: "orchard",
          seen_json: ["valves.ts"],
          permitted: true,
          decision: null,
        }),
      ),
      Effect.provide(upgrade),
    ),
  ),
);
