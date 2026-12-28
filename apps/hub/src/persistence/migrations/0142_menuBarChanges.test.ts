import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuditLog } from "../../activity/auditLog.ts";
import { recordedEntries } from "../../activity/testAuditLog.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0142_menuBarChanges",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'reader@example.test','Reader','admin','2026-01-01')`;
    yield* sql`insert into hub_events(at,owner,event_json,detail_json)
      values ('2026-01-01',${owner},'{"_tag":"ClientSettingChanged","setting":"icon"}','{}')`;
  }),
);

test(
  "the audit log reads earlier setting changes alongside a client's menu bar change",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const audit = yield* AuditLog;
      yield* audit.recordForOwner({
        owner,
        by: null,
        event: { _tag: "ClientSettingChanged", setting: "menuBar" },
        detail: {},
      });
      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "ClientSettingChanged", setting: "icon" },
          { _tag: "ClientSettingChanged", setting: "menuBar" },
        ],
      );
    }).pipe(Effect.provide(AuditLog.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
