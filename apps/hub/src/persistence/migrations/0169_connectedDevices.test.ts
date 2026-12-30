import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connectedDevices, disconnectDevice } from "../../mobile/connectedDevices.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const other = UserId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";
const future = "2999-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0169_connectedDevices",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'kit@example.test','Kit','user',${at}),(${other},'sam@example.test','Sam','user',${at})`;
    yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at)
      values ('browser',${owner},${at},${future}),('mobile-read-code:example',${owner},${at},${future}),
      ('mobile-read:first',${owner},${at},${future}),('mobile-read:second',${other},${at},${future}),
      ('mobile-read:old',${owner},${at},'2000-01-01T00:00:00.000Z')`;
  }),
);

test(
  "only the owner can see and disconnect a mobile sign-in after upgrading",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const devices = yield* connectedDevices(owner);
      const [first] = devices;
      assert(first);
      assert.deepEqual(devices, [{ id: first.id, label: "FleetFrog app", connectedAt: at }]);
      assert.notEqual(first.id, "mobile-read:first");
      yield* disconnectDevice(other, first.id);
      assert.deepEqual(yield* connectedDevices(owner), devices);
      yield* disconnectDevice(owner, first.id);
      assert.deepEqual(yield* connectedDevices(owner), []);
      assert.equal((yield* connectedDevices(other)).length, 1);
      assert.equal(
        (yield* sql`select user_id from dashboard_sessions where token_hash='browser'`).length,
        1,
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
