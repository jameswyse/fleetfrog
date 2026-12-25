import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { readUsage } from "../../usage/readUsage.ts";
import { UsageCounter } from "../../usage/usageCounter.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const at = "2026-12-01T10:00:00.000Z";

const report = {
  kind: "usage",
  at,
  model: "heron",
  turn: null,
  request: null,
  total: null,
  last: null,
  claude: {
    message: "one",
    uncached: 10,
    cached: 0,
    cacheWrite: 0,
    output: 5,
    reasoning: null,
  },
};

const upgrade = upgradedTestDatabase(
  "0090",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    for (const [index, settings] of [{ branch: "feat/gates" }, { effort: "high" }].entries()) {
      const session = randomUUID();

      const claude = { ...report.claude, message: `message-${index}` };

      yield* sql`insert into history_sessions ${sql.insert({
        owner,
        session,
        machine: "shed",
        source_tool: "claude-code",
        source_session: session,
        events: 1,
        target: 1,
        chain: "counted",
        counted_chain: "counted",
      })}`;
      yield* sql`insert into history_events ${sql.insert({
        owner,
        session,
        ordinal: 0,
        kind: "usage",
        details: JSON.stringify({ ...report, claude }),
      })}`;
      yield* sql`insert into history_usage ${sql.insert({
        owner,
        session,
        start: at,
        model: "heron",
        input: 10,
        cache_read: 0,
        cache_write: 0,
        output: 5,
      })}`;
      yield* sql`insert into history_activity(owner,session,reader,source,kind,key,at,details)
        values (${owner},${session},2,'log','settings',${at},${at},${JSON.stringify(settings)}::jsonb)`;
    }
  }),
);

test(
  "usage counted before the upgrade moves to the branch its session recorded, and keeps its total",
  liveEffect(() =>
    Effect.gen(function* () {
      const tokensByBranch = readUsage(
        { owner, projects: "all" },
        { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC", by: "branch" },
      ).pipe(
        Effect.map(({ groups, total, uncounted }) => ({
          groups: Object.fromEntries(groups.map(({ id, input }) => [id ?? "unknown", input])),
          total: total.input,
          uncounted,
        })),
      );

      assert.deepEqual(yield* tokensByBranch, { groups: { unknown: 20 }, total: 20, uncounted: 1 });
      yield* UsageCounter.use(({ countStale }) => countStale);
      assert.deepEqual(yield* tokensByBranch, {
        groups: { ":feat/gates": 10, unknown: 10 },
        total: 20,
        uncounted: 0,
      });
    }).pipe(
      Effect.provide(
        UsageCounter.layer.pipe(Layer.provide(ChangeNotices.layer), Layer.provideMerge(upgrade)),
      ),
    ),
  ),
);
