import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connectedDevices, disconnectDevice } from "../../mobile/connectedDevices.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const id = randomUUID();

const upgrade = upgradedTestDatabase(
  "0178_mobileNotifications",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'test@example.test','Viewer','user',now())`;
    yield* sql`insert into dashboard_sessions(token_hash,user_id,device_id,device_label,created_at,expires_at)
    values ('mobile-read:old',${owner},${id},'Phone','2026-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z')`;
  }),
);

test(
  "upgrading keeps old sign-ins read-only and disconnect removes the device's subscription",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.equal((yield* connectedDevices(owner))[0]?.id, id);
      assert.deepEqual(
        yield* sql`select notification_consent from dashboard_sessions where device_id=${id}`,
        [{ notification_consent: false }],
      );
      yield* sql`insert into mobile_notifications(device_id,destination,time_zone) values(${id},'{}','UTC')`;
      yield* disconnectDevice(owner, id);
      assert.deepEqual(yield* sql`select device_id from mobile_notifications`, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
