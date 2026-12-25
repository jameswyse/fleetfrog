import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessions } from "../../history/listSessions.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

import type { Schema } from "effect";

const owner = UserId.make(randomUUID());
const session = randomUUID();
const at = "2026-09-01T10:00:00.000Z";
const path = "/home/sam/orchard/src/basket.ts";

const tool = (key: string, event: number, details: Schema.JsonObject) => ({
  owner,
  session,
  event,
  reader: 1,
  at,
  source: "log",
  kind: "tool",
  key,
  details: JSON.stringify(details),
});

const upgrade = upgradedTestDatabase(
  "0091_editedFiles",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions ${sql.insert({
      owner,
      session,
      machine: randomUUID(),
      chain: "a".repeat(64),
      events: 3,
      target: 3,
      started_at: at,
      active_at: at,
    })}`;
    yield* sql`insert into history_activity ${sql.insert([
      tool("read", 1, { outcome: "ok" }),
      tool("edit", 2, { outcome: "ok", files: [{ path, added: 3, removed: 1 }] }),
    ])}`;
  }),
);

test(
  "edits recorded before the upgrade are found after it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sessions } = yield* readSessions(
        { owner, projects: "all" },
        { edited: "src/basket.ts" },
      );

      assert.match(sessions, [{ session, edit: { path, at, ordinal: 2 } }]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
