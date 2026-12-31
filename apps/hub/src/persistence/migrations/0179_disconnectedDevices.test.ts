import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { forgetDisconnectedDevices } from "../../installation/databaseBackup.ts";
import { connectedDevices, disconnectDevice } from "../../mobile/connectedDevices.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const id = randomUUID();
const at = "2026-01-01T00:00:00.000Z";
const future = "2999-01-01T00:00:00.000Z";

const restore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`select current_schema() as name`;

  const name = yield* Schema.decodeUnknownEffect(
    Schema.String.check(Schema.isPattern(/^sandbox_[a-f0-9]+$/u)),
  )(row?.name);

  yield* sql.unsafe(forgetDisconnectedDevices.replaceAll("hub.", name + "."));
});

const upgrade = upgradedTestDatabase(
  "0179_disconnectedDevices",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* restore;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'kit@example.test','Kit','user',${at})`;
    yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at,device_id,device_label)
      values ('mobile-read:phone',${owner},${at},${future},${id},'Phone')`;
    yield* sql`insert into mobile_notifications(device_id) values (${id})`;
  }),
);

test(
  "an upgrade keeps existing sign-ins and restoring either schema forgets disconnects",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const markers = sql`select token_hash, expires_at from disconnected_devices`;

      assert.deepEqual(yield* connectedDevices(owner), [{ id, label: "Phone", connectedAt: at }]);
      yield* disconnectDevice(UserId.make(randomUUID()), id);
      assert.deepEqual(yield* markers, []);
      yield* sql`insert into disconnected_devices values ('old','2000-01-01T00:00:00.000Z')`;
      yield* disconnectDevice(owner, id);
      yield* disconnectDevice(owner, id);
      assert.deepEqual(yield* connectedDevices(owner), []);
      assert.deepEqual(yield* sql`select device_id from mobile_notifications`, []);
      assert.deepEqual(yield* markers, [{ token_hash: "mobile-read:phone", expires_at: future }]);
      yield* restore;
      assert.deepEqual(yield* markers, []);
    }).pipe(Effect.provide(upgrade)),
  ),
);
