import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { listGrants } from "../../client/clientGrants.ts";
import { readDraft, readPublished } from "../../skills/skillStorage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0191_skills",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,label,settings_write,fleet_actions)
      values (${randomUUID()},${owner},${randomUUID()},'edit','Workshop',true,true)`;
  }),
);

test(
  "existing accounts start without skills, and existing clients can't edit them",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.match(yield* listGrants(owner), [{ fleetActions: true, skillsEdit: false }]);
      assert.equal(yield* readPublished(owner), null);
      assert.deepEqual(yield* readDraft(owner), []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
