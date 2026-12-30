import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { readUsage } from "../../usage/readUsage.ts";
import { UsageCounter } from "../../usage/usageCounter.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const at = "2026-12-01T10:00:00Z";
const session = randomUUID();

const upgrade = upgradedTestDatabase(
  "0164_cacheHitRate",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const saved = (columns: string[]) =>
      JSON.stringify({ ...defaultPreferences, usage: { columns } });

    yield* sql`insert into users(id,email,display_name,role,created_at,preferences_json)
      values (${owner},'owner@example.test','Owner','admin',${at},${saved(["input"])})`;
    yield* sql`insert into settings(id,open_preferences_json) values (1,${saved([])})`;
    yield* sql`insert into history_sessions(owner,session,machine,source_tool,source_session,events,target,chain,counted_chain)
      values (${owner},${session},'shed','claude-code',${session},2,2,'a','a')`;

    for (const [ordinal, cached] of [null, 30].entries()) {
      const details = {
        kind: "usage",
        at,
        model: "heron",
        turn: null,
        request: null,
        total: null,
        last: null,
        claude: {
          message: String(ordinal),
          uncached: 20,
          cached,
          cacheWrite: 10,
          output: 5,
          reasoning: null,
        },
      };

      yield* sql`insert into history_events(owner,session,ordinal,kind,details)
        values (${owner},${session},${ordinal},'usage',${JSON.stringify(details)})`;
    }

    yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output)
      values (${owner},${session},${at},'heron',40,30,20,10)`;
  }),
);

test(
  "upgrading adds cache hit rate to chosen columns and recounts mixed usage without changing totals",
  liveEffect(() =>
    Effect.gen(function* () {
      const { get, update } = yield* PreferencesStore;
      assert.deepEqual((yield* get(owner)).usage.columns, ["input", "cacheHitRate"]);
      assert.deepEqual((yield* get(null)).usage.columns, ["cacheHitRate"]);
      yield* update(owner, {
        usage: { columns: [], sort: { by: "cacheHitRate", descending: true } },
      });
      assert.deepEqual((yield* get(owner)).usage, {
        columns: [],
        sort: { by: "cacheHitRate", descending: true },
      });

      const usage = readUsage(
        { owner, projects: "all" },
        { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC", by: "type" },
      );

      const tokens = { input: 40, cacheRead: 30, cacheWrite: 20, output: 10 };
      assert.match(yield* usage, { total: { ...tokens, cacheHitRate: null }, uncounted: 1 });
      yield* UsageCounter.use(({ countStale }) => countStale).pipe(
        Effect.provide(UsageCounter.layer),
      );
      const report = yield* usage;
      assert.match(report, { total: { ...tokens, cacheHitRate: 0.5 }, uncounted: 0 });
      assert(report.groups.every((group) => group.cacheHitRate === null));
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
