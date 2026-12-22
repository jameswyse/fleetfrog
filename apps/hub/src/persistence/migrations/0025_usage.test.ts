import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readUsage } from "../../usage/readUsage.ts";
import { UsageCounter } from "../../usage/usageCounter.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const project = randomUUID();
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0025_usage",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,project,machine,events,target,chain)
      values (${owner},${session},${project},'workshop',2,2,'abc')`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,details) values
      (${owner},${session},0,'session','{"kind":"session","at":null,"turn":null,"model":null}'),
      (${owner},${session},1,'usage','{"kind":"usage","at":"2026-06-03T10:00:00Z","turn":null,"model":null,"last":null,"request":null,"total":{"input":40,"output":20,"cached":10,"reasoning":3}}')`;
    yield* sql`update history_sessions set usage_summary='{"version":"3"}'::jsonb`;
  }),
);

test(
  "sessions stored before the upgrade are counted, and purging one erases its usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { countStale } = yield* UsageCounter;

      const totals = countStale.pipe(
        Effect.andThen(
          readUsage(
            { owner, projects: "all" },
            { from: "2026-06-01", to: "2026-06-30", timeZone: "UTC", by: "project" },
          ),
        ),
      );

      assert.match(yield* totals, {
        groups: [{ id: project, sessions: 1, input: 30, cacheRead: 10, output: 20, reasoning: 3 }],
        uncounted: 0,
      });

      yield* sql`select purge_codex_session(${owner},${session})`;
      assert.match(yield* totals, { groups: [], total: { sessions: 0 } });
      assert.deepEqual(yield* sql`select 1 from history_responses`, []);
      assert.deepEqual(yield* sql`select 1 from history_usage`, []);
    }).pipe(Effect.provide(UsageCounter.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
