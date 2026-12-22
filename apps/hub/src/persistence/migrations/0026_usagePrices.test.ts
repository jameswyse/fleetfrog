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
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0026_usagePrices",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,chain,counted_chain,claude_session)
      values (${owner},${session},'workshop',1,1,'abc','abc',${session})`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,details) values
      (${owner},${session},0,'usage','{"kind":"usage","at":"2026-06-03T10:00:00Z","turn":null,"model":"claude-opus-5-6","last":null,"total":null,"request":"one","speed":"fast","claude":{"message":"one","uncached":0,"cached":0,"cacheWrite":1000000,"cacheWriteHour":1000000,"output":0,"reasoning":null}}')`;
    yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output)
      values (${owner},${session},'2026-06-03T10:00:00Z','claude-opus-5-6',0,0,1000000,0)`;
  }),
);

test(
  "usage counted before the upgrade keeps its tokens, and a recount adds what its price needs",
  liveEffect(() =>
    Effect.gen(function* () {
      const { countStale } = yield* UsageCounter;

      const report = readUsage(
        { owner, projects: "all" },
        { from: "2026-06-01", to: "2026-06-30", timeZone: "UTC", by: "model" },
      );

      assert.match(yield* report, { total: { cacheWrite: 1_000_000, cost: 5 }, uncounted: 1 });

      yield* countStale;
      assert.match(yield* report, { total: { cacheWrite: 1_000_000, cost: 16 }, uncounted: 0 });
    }).pipe(Effect.provide(UsageCounter.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
