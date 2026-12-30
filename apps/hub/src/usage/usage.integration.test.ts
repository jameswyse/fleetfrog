import { randomUUID } from "node:crypto";

import { Array, Effect, Layer, Logger, Record, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { BranchKey } from "@fleetfrog/protocol/domain/branchKey";
import { NativeSessionId, ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";
import recorded from "@fleetfrog/protocol/domain/history.recorded.json" with { type: "json" };
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { testCheckout } from "@fleetfrog/protocol/domain/testFleet";
import { UsageGrouping } from "@fleetfrog/protocol/domain/usage";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { execute } from "../client/testInstallation.ts";
import { testGithub } from "../github/testGithub.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { hubSessionId } from "../history/recordingId.ts";
import {
  claudeResponse as response,
  common,
  correction,
  folder,
  header,
  line,
  orchard,
  origin,
  readTokens,
  setup,
  tokens,
  usage,
  usageRead,
  withEarlierClaudeUsage,
} from "../history/testHistory.ts";
import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { PriceStore } from "../settings/priceStore.ts";
import { readUsage } from "./readUsage.ts";
import { sessionTotals } from "./sessionTotals.ts";
import { markCodexCopies } from "./usageCounter.ts";

import type { HistoryOrigin } from "@fleetfrog/protocol/agent/history";
import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { HistoryReader } from "../history/visibleHistory.ts";

const forkedSession = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, position, reader } = hub;
  const { claude } = hub;

  const shared = [
    response("one", "2026-06-03T10:00:00Z", 1),
    response("two", "2026-06-03T10:20:00Z", 2),
  ];

  const save = Effect.fnUntraced(function* (pieces: readonly string[]) {
    const session = NativeSessionId.make(randomUUID());

    const stored = yield* history.append(machineId, {
      ...claude,
      session,
      position,
      target: pieces.length,
      pieces,
    });

    assert(stored._tag === "Position");

    return { ...claude, session, position: stored.position };
  });

  const original = yield* save([header, ...shared]);
  assert.match(yield* readTokens(hub, reader.client), [{ sessions: 1, output: 3 }]);

  const fork = yield* save([header, ...shared, response("three", "2026-06-04T09:00:00Z", 4)]);

  return { ...hub, original, fork };
});

const priced = (
  message: string,
  model: string,
  counts: { uncached: number; cached?: number | null; output: number } & Record<
    string,
    number | null
  >,
  speed?: string,
) =>
  line({
    ...common,
    at: "2026-06-03T10:00:00Z",
    kind: "usage",
    model,
    request: "request-" + message,
    claude: { message, cached: 0, cacheWrite: 0, reasoning: null, ...counts },
    ...(speed && { speed }),
    last: null,
    total: null,
  });

const costs = Effect.fnUntraced(function* (
  pieces: readonly string[],
  tool: HistoryTool = "claude-code",
  by: UsageGrouping = "model",
) {
  const hub = yield* setup;
  const session = { ...hub.key, tool, session: NativeSessionId.make(randomUUID()) };

  yield* hub.history.append(hub.machineId, {
    ...session,
    position: hub.position,
    target: pieces.length + 1,
    pieces: [header, ...pieces],
  });

  yield* hub.usageCounter.countStale;

  return yield* hub.reader.client("Usage", { ...usageRead, by });
});

test(
  "DeepSeek omits zero cache reads from otherwise complete usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const prompt = (message: string, uncached: number, cached: number | null) =>
        line({
          ...common,
          kind: "usage",
          model: "heron",
          at: "2026-06-03T10:00:00Z",
          request: null,
          response: { message, uncached, cached, cacheWrite: null, output: 5, reasoning: null },
          last: null,
          total: null,
        });

      const { total } = yield* costs(
        [prompt("first", 100, null), prompt("next", 10, 90)],
        "deepseek",
      );

      assert.match(total, { input: 110, cacheRead: 90, cacheHitRate: 0.45 });
    }),
  ),
);

test(
  "cache hit rate counts reported misses and skips unknown reads in the same bucket",
  liveEffect(() =>
    Effect.gen(function* () {
      const { total, groups, agents } = yield* costs([
        priced("hit", "heron", { uncached: 10, cached: 60, cacheWrite: 10, output: 100 }),
        priced("missing", "heron", { uncached: 50, cached: null, cacheWrite: 20, output: 0 }),
        priced("miss", "swift", { uncached: 20, cached: 0, output: 0 }),
        priced("silent", "finch", { uncached: 200, cached: null, output: 0 }),
        priced("empty", "tern", { uncached: 0, cached: 0, output: 10 }),
      ]);

      assert.match(total, {
        input: 280,
        cacheRead: 60,
        cacheWrite: 30,
        output: 110,
        cacheHitRate: 0.6,
      });
      assert.match(agents, [{ cacheHitRate: 0.6 }]);
      assert.deepEqual(
        Object.fromEntries(groups.map(({ id, cacheHitRate }) => [id, cacheHitRate])),
        {
          heron: 0.75,
          swift: 0,
          finch: null,
          tern: null,
        },
      );
    }),
  ),
);

test(
  "type separates read and write prices, includes reasoning once and leaves unknown costs out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { groups, total, hasFast } = yield* costs(
        [
          priced(
            "cached",
            "claude-opus-5-6",
            {
              uncached: 100_000,
              cached: 200_000,
              cacheWrite: 100_000,
              cacheWriteHour: 50_000,
              output: 20_000,
              reasoning: 10_000,
            },
            "fast",
          ),
          priced("unknown", "heron", { uncached: 21, output: 4 }),
          priced("partial", "grok-4.7", { uncached: 100_000, cacheWrite: 8, output: 0 }),
        ],
        "claude-code",
        "type",
      );

      assert.equal(hasFast, true);
      assert.match(total, {
        sessions: 1,
        cost: 3.18,
        unpriced: 33,
        reasoning: 10_000,
        cacheSaving: 1.02,
      });
      assert.deepEqual(
        Object.fromEntries(groups.map(({ id, cost, unpriced }) => [id, [cost, unpriced]])),
        {
          input: [1, 21],
          cacheRead: [0.08, 0],
          cacheWrite: [1.3, 8],
          output: [0.8, 4],
        },
      );
    }),
  ),
);

test(
  "fast includes ultrafast at its own rate and the premium excludes unpriced work",
  liveEffect(() =>
    Effect.gen(function* () {
      const counts = { uncached: 10_000, output: 1_000 };

      const { groups, total } = yield* costs(
        [
          priced("normal", "claude-opus-5-6", counts),
          priced("quick", "claude-opus-5-6", counts, "fast"),
          priced("quicker", "gpt-6.2-sol", counts, "ultrafast"),
          priced("unknown", "heron", counts, "fast"),
        ],
        "claude-code",
        "speed",
      );

      assert.match(total, { sessions: 1, cost: 0.27, unpriced: 11_000 });
      assert.match(
        groups.find(({ id }) => id === "standard"),
        { cost: 0.06, unpriced: 0 },
      );
      assert.match(
        groups.find(({ id }) => id === "fast"),
        { cost: 0.21, extraForFast: 0.12, unpriced: 11_000 },
      );
    }),
  ),
);

const cents = (cost: number | null | undefined) => cost && Number(cost.toFixed(6));

test(
  "a long Codex prompt costs the long price throughout, at the speed it ran, with cache writes priced on their own",
  liveEffect(() =>
    Effect.gen(function* () {
      const long = {
        input: 300_000,
        cached: 100_000,
        cacheWrite: 100_000,
        output: 10_000,
        reasoning: 0,
      };

      const prompt = (model: string, turn: number, fields: { speed?: string }) =>
        line({
          ...common,
          ...fields,
          at: "2026-06-03T10:00:00Z",
          kind: "usage",
          model,
          turn: `turn-${turn}`,
          request: null,
          last: long,
          total: Record.map(long, (count) => count * turn),
        });

      const { groups } = yield* costs(
        [prompt("gpt-6-sol-2026-05-01", 1, {}), prompt("gpt-6.2-sol", 2, { speed: "ultrafast" })],
        "codex",
      );

      assert.deepEqual(
        Object.fromEntries(groups.map(({ id, input, cost }) => [id, [input, cents(cost)]])),
        { "gpt-6-sol-2026-05-01": [100_000, 1.09], "gpt-6.2-sol": [100_000, 3.21] },
      );
    }),
  ),
);

test(
  "each model's tokens cost what its provider lists for that prompt size, speed and cache",
  liveEffect(() =>
    Effect.gen(function* () {
      const { groups } = yield* costs([
        priced("example", "claude-opus-5-6", { uncached: 10_000, cached: 40_000, output: 15_000 }),
        priced("quick", "claude-fable-5-2", { uncached: 1_000_000, output: 100_000 }, "fast"),
        priced("dated", "claude-haiku-4-5-20251001", { uncached: 1_000_000, output: 100_000 }),
        priced("short", "claude-haiku-5-5", { uncached: 100_000, output: 10_000 }),
        priced("long", "claude-haiku-5-5", { uncached: 200_000, output: 10_000 }),
        priced("hour", "claude-sonnet-5-6", {
          uncached: 0,
          cacheWrite: 1_000_000,
          cacheWriteHour: 600_000,
          output: 0,
        }),
      ]);

      assert.deepEqual(Object.fromEntries(groups.map(({ id, cost }) => [id, cents(cost)])), {
        "claude-opus-5-6": 0.348,
        "claude-fable-5-2": 24,
        "claude-haiku-4-5-20251001": 1.5,
        "claude-haiku-5-5": 0.14,
        "claude-sonnet-5-6": 3.4,
      });
    }),
  ),
);

test(
  "caching saves the full input price less what cached tokens cost, less the extra to write them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { total } = yield* costs([
        priced("cached", "claude-opus-5-6", {
          uncached: 0,
          cached: 1_000_000,
          cacheWrite: 200_000,
          cacheWriteHour: 100_000,
          output: 0,
        }),
      ]);

      assert.equal(cents(total.cacheSaving), 3.3);
    }),
  ),
);

test(
  "tokens from an unknown model, or at a speed with no price, are unpriced and add nothing to the cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const { groups, total, series } = yield* costs([
        priced("known", "claude-opus-5-6", { uncached: 1_000_000, output: 0 }),
        priced("unknown", "heron", { uncached: 500, output: 20 }),
        priced("quick", "claude-opus-4-8", { uncached: 100, output: 10 }, "fast"),
      ]);

      assert.match(
        groups.find(({ id }) => id === "heron"),
        { cost: null, cacheSaving: null, unpriced: 520 },
      );
      assert.match(
        groups.find(({ id }) => id === "claude-opus-4-8"),
        { cost: null, cacheSaving: null, unpriced: 110 },
      );
      assert.match(
        series.find(({ id }) => id === "heron"),
        { cost: null, tokens: 520 },
      );
      assert.match(total, { cost: 4, unpriced: 630 });
    }),
  ),
);

test(
  "responses copied into a fork count once, along with what the fork added",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* forkedSession;

      assert.match(yield* readTokens(hub, hub.reader.client), [
        { id: hub.project, input: 30, cacheRead: 300, cacheWrite: 15, output: 7, reasoning: null },
      ]);
    }),
  ),
);

test(
  "a Codex fork that repeats its parent's usage at a later time adds only its own",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader } = hub;

      const codexUsage = (at: string, turn: string, input: number, total: number) => {
        const counts = (amount: number) => ({
          input: amount,
          output: amount / 10,
          cached: 0,
          reasoning: 0,
        });

        return line({
          at,
          turn,
          model: "heron",
          kind: "usage",
          request: null,
          last: counts(input),
          total: counts(total),
        });
      };

      const upload = (pieces: readonly string[]) =>
        history.append(machineId, {
          ...key,
          session: NativeSessionId.make(randomUUID()),
          position,
          target: pieces.length,
          pieces,
        });

      yield* upload([
        header,
        codexUsage("2026-06-03T10:00:00Z", "turn-1", 100, 100),
        codexUsage("2026-06-03T10:20:00Z", "turn-2", 200, 300),
      ]);
      yield* upload([
        header,
        codexUsage("2026-06-04T09:00:00Z", "turn-1", 100, 100),
        codexUsage("2026-06-04T09:00:00Z", "turn-2", 200, 300),
        codexUsage("2026-06-04T09:10:00Z", "turn-3", 50, 350),
      ]);

      assert.match(yield* readTokens(hub, reader.client), [
        { sessions: 2, input: 350, output: 35 },
      ]);
      const { series } = yield* reader.client("Usage", usageRead);
      assert.deepEqual(
        series.map(({ start, tokens: amount }) => [start, amount]),
        [
          ["2026-06-03", 330],
          ["2026-06-04", 55],
        ],
      );
    }),
  ),
);

test(
  "purging either session of a fork keeps the responses the other still holds",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* forkedSession;
      const { reader, rpc, owner } = hub;
      const { sessions } = yield* reader.client("Sessions", {});

      const longest = sessions.toSorted((left, right) => right.events - left.events)[0];
      assert(longest);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: longest.session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match(yield* readTokens(hub, reader.client), [{ sessions: 1, output: 3 }]);
    }),
  ),
);

test(
  "purging the original of a fork moves its responses to the copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* forkedSession;
      const { reader, rpc, owner } = hub;
      const { sessions } = yield* reader.client("Sessions", {});

      const shortest = sessions.toSorted((left, right) => left.events - right.events)[0];
      assert(shortest);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: shortest.session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match(yield* readTokens(hub, reader.client), [{ sessions: 1, output: 7 }]);
    }),
  ),
);

test(
  "days start at midnight in the reader's time zone, by its current or older name, and one day splits into hours",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, history, machineId, position, usageCounter, ...hub } = yield* setup;
      const { claude } = hub;

      yield* history.append(machineId, {
        ...claude,
        position,
        target: 4,
        pieces: [
          header,
          response("late", "2026-06-02T18:29:59Z", 1),
          response("early", "2026-06-02T18:30:00Z", 2),
          response("noon", "2026-06-03T06:40:00Z", 4),
        ],
      });
      yield* usageCounter.countStale;

      for (const timeZone of ["Asia/Kolkata", "Asia/Calcutta"]) {
        const read = { ...usageRead, timeZone, by: "model" } as const;
        const days = yield* reader.client("Usage", read);

        assert.deepEqual(days.series, [
          { start: "2026-06-02", id: "heron", tokens: 116, cost: null, unpriced: 116 },
          { start: "2026-06-03", id: "heron", tokens: 236, cost: null, unpriced: 236 },
        ]);

        const day = yield* reader.client("Usage", {
          ...read,
          from: "2026-06-03",
          to: "2026-06-03",
        });

        assert.deepEqual(day.series, [
          { start: "2026-06-03T00:00", id: "heron", tokens: 117, cost: null, unpriced: 117 },
          { start: "2026-06-03T12:00", id: "heron", tokens: 119, cost: null, unpriced: 119 },
        ]);
        assert.match(day, { total: { sessions: 1, output: 6 }, uncounted: 0 });
      }
    }),
  ),
);

test(
  "usage splits by agent and narrows to one, counting a session once in the total",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader } = hub;
      const { claude } = hub;
      yield* history.append(machineId, { ...key, position, target: 2, pieces: [header, usage] });
      yield* history.append(machineId, {
        ...claude,
        position,
        target: 3,
        pieces: [
          header,
          response("one", "2026-06-03T10:00:00Z", 1),
          response("two", "2026-06-04T10:00:00Z", 2),
        ],
      });
      yield* hub.usageCounter.countStale;

      const both = yield* reader.client("Usage", { ...usageRead, by: "day" });
      assert.match(both.total, { sessions: 2, input: 48, output: 23 });
      assert.match(
        both.groups.toSorted((left, right) => (left.id ?? "").localeCompare(right.id ?? "")),
        [
          { id: "2026-06-03", sessions: 2, output: 21 },
          { id: "2026-06-04", sessions: 1, output: 2 },
        ],
      );

      const codex = yield* reader.client("Usage", { ...usageRead, agent: "codex" });
      assert.match(codex.agents, [{ id: "codex", ...tokens }]);
      assert.equal(codex.agents.length, 1);
    }),
  ),
);

test(
  "an earlier usage interval on the first collection day warns but the current interval does not",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      yield* withEarlierClaudeUsage(hub);

      const report = Effect.fnUntraced(function* (observed: string) {
        yield* SqlClient.SqlClient.use(
          (sql) => sql`update claude_collection set observed_at=${observed}`,
        ).pipe(Effect.provide(hub.database));

        return yield* hub.reader.client("Usage", { ...usageRead, from: "2026-04-01" });
      });

      assert.match(yield* report("2026-05-28T14:00:00Z"), {
        claudeUsageMayBeIncompleteBefore: "2026-04-28",
      });
      assert.match(yield* report("2026-05-28T10:05:00Z"), {
        claudeUsageMayBeIncompleteBefore: null,
      });
    }),
  ),
);

test(
  "only visible Claude usage from before collection warns about a possibly empty earlier period",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { reader, project, machineId } = hub;
      yield* withEarlierClaudeUsage(hub);

      const report = (filters: UsageFilters) =>
        reader.client("Usage", { ...usageRead, ...filters });

      const earlier = yield* report({ project, machine: machineId, model: "heron" });
      assert.equal(earlier.total.sessions, 0);
      assert.equal(earlier.claudeUsageMayBeIncompleteBefore, "2026-06-10");
      assert.equal((yield* report({ agent: "codex" })).claudeUsageMayBeIncompleteBefore, null);
      assert.equal((yield* report({ model: "swift" })).claudeUsageMayBeIncompleteBefore, null);
      assert.equal((yield* report({ project: null })).claudeUsageMayBeIncompleteBefore, null);
      assert.equal(
        (yield* report({ machine: MachineId.make(randomUUID()) })).claudeUsageMayBeIncompleteBefore,
        null,
      );
    }),
  ),
);

test(
  "usage counts the waiting sessions it was asked about, not another machine's or project's",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const machine = MachineId.make(randomUUID());
      const project = ProjectId.make(randomUUID());

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
      yield* sql`insert into history_sessions(owner,session,machine,project,events,target,chain,source_tool,source_session)
        values (${owner},${randomUUID()},${machine},${project},1,1,'one','claude-code',${randomUUID()}),
          (${owner},${randomUUID()},${randomUUID()},null,1,1,'two','claude-code',${randomUUID()})`;

      const waiting = (filters: UsageFilters) =>
        readUsage({ owner, projects: "all" }, { ...usageRead, ...filters }).pipe(
          Effect.map(({ uncounted }) => uncounted),
        );

      assert.equal(yield* waiting({}), 2);
      assert.equal(yield* waiting({ machine }), 1);
      assert.equal(yield* waiting({ project: null }), 1);
      assert.equal(yield* waiting({ agent: "codex" }), 0);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a price an admin sets covers every speed, prompt size and dated name, beats FleetFrog's, and can be removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { update } = yield* PriceStore;
      const owner = UserId.make(randomUUID());
      const session = SessionId.make(randomUUID());

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
      yield* sql`insert into history_sessions(owner,session,machine,events,target,chain,counted_chain)
        values (${owner},${session},${randomUUID()},1,1,'one','one')`;

      const million = 1_000_000;

      const spend = (model: string, speed: string | null, promptOver: number, start: string) =>
        sql`insert into history_usage
          (owner,session,start,model,speed,prompt_over,input,cache_read,cache_write,cache_write_hour,output)
          values (${owner},${session},${start},${model},${speed},${promptOver},
            ${million},${million},${million},${million / 2},${million})`;

      yield* spend("orchard-large", null, 0, "2026-06-03T10:00:00Z");
      yield* spend("orchard-large-20260101-20260202", "fast", 272_000, "2026-06-04T10:00:00Z");
      yield* spend("claude-haiku-4-5", null, 0, "2026-06-05T10:00:00Z");
      yield* spend("gemini-3.1-pro", null, 200_000, "2026-06-06T10:00:00Z");
      yield* spend("kimi-code/k3", null, 0, "2026-06-07T10:00:00Z");

      const modelCosts = readUsage({ owner, projects: "all" }, { ...usageRead, by: "model" }).pipe(
        Effect.map(
          ({ groups }) => new Map(groups.map(({ id, cost, unpriced }) => [id, [cost, unpriced]])),
        ),
      );

      const listed = 1 + 0.1 + (1.25 + 2) / 2 + 5;

      const unset = new Map([
        ["orchard-large", [null, 4 * million]],
        ["orchard-large-20260101-20260202", [null, 4 * million]],
        ["claude-haiku-4-5", [listed, 0]],
        ["gemini-3.1-pro", [4 + 0.4 + (4 + 8) / 2 + 18, 0]],
        ["kimi-code/k3", [3 + 0.3 + (3 + 6) / 2 + 15, 0]],
      ]);

      assert.deepEqual(yield* modelCosts, unset);

      const blank = { cacheRead: null, cacheWrite: null };
      yield* update({
        model: "orchard-large-20260101-20260202",
        price: { input: 2, output: 7, ...blank },
      });
      yield* update({
        model: "claude-haiku-4-5",
        price: { input: 0, output: 3, cacheRead: 0.5, cacheWrite: 4 },
      });
      yield* Effect.forEach(["gemini-3.1-pro", "kimi-code/k3"], (model) =>
        update({ model, price: { input: 1, output: 2, ...blank } }),
      );

      assert.deepEqual(
        yield* modelCosts,
        new Map([
          ["orchard-large", [13, 0]],
          ["orchard-large-20260101-20260202", [13, 0]],
          ["claude-haiku-4-5", [7.5, 0]],
          ["gemini-3.1-pro", [5, 0]],
          ["kimi-code/k3", [5, 0]],
        ]),
      );

      const { cost } = yield* sessionTotals({ owner, projects: "all" }, [session]);
      assert.deepEqual(cost, { known: 43.5, complete: true });

      yield* Effect.forEach(
        ["orchard-large", "claude-haiku-4-5", "gemini-3.1-pro", "kimi-code/k3"],
        (model) => update({ model, price: null }),
      );
      assert.deepEqual(yield* modelCosts, unset);
    }).pipe(Effect.provide(PriceStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

const spentSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = UserId.make(randomUUID());
  const machine = MachineId.make(randomUUID());

  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

  const spend = Effect.fnUntraced(function* (
    model: string,
    output: number,
    {
      project = null,
      previous = [],
      parent = null,
      counted = true,
    }: {
      project?: string | null;
      previous?: readonly string[];
      parent?: string | null;
      counted?: boolean;
    } = {},
  ) {
    const session = SessionId.make(randomUUID());

    yield* sql`insert into history_sessions
      (owner,session,machine,project,previous_projects,events,target,chain,counted_chain,parent,title)
      values (${owner},${session},${machine},${project},${previous}::text[],1,1,'one',${counted ? "one" : null},${parent},${`${model} ${output}`})`;
    yield* sql`insert into history_usage
      (owner,session,start,model,input,cache_read,cache_write,output)
      values (${owner},${session},'2026-06-03T10:00:00Z',${model},0,0,0,${output})`;

    return session;
  });

  const top = (projects: HistoryReader["projects"] = "all") =>
    readUsage({ owner, projects }, usageRead).pipe(Effect.map(({ topSessions }) => topSessions));

  const cost = (session: typeof SessionId.Type, projects: HistoryReader["projects"] = "all") =>
    sessionTotals({ owner, projects }, [session]).pipe(Effect.map((totals) => totals.cost));

  return { spend, top, cost };
});

test(
  "usage names the ten sessions that cost most and the ten with the most tokens",
  liveEffect(() =>
    Effect.gen(function* () {
      const { spend, top } = yield* spentSessions;

      yield* Effect.forEach(Array.range(1, 12), (output) => spend("claude-fable-5", output));
      yield* Effect.forEach(Array.range(1, 12), (output) => spend("heron", output * 100));

      const ranked = yield* top();
      const outputs = Array.range(3, 12).toReversed();

      assert.deepEqual(
        ranked.cost.map(({ title }) => title),
        outputs.map((output) => `claude-fable-5 ${output}`),
      );
      assert.deepEqual(
        ranked.tokens.map(({ title }) => title),
        outputs.map((output) => `heron ${output * 100}`),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a top session includes the usage of its subagents and says how much it was, unless the reader can't see it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { spend, top } = yield* spentSessions;
      const project = ProjectId.make(randomUUID());

      const previous = [ProjectId.make(randomUUID())];

      const hidden = yield* spend("heron", 1, { project, previous });
      const main = yield* spend("heron", 10, { project, parent: hidden });
      const subagent = yield* spend("heron", 200, { project, parent: main });
      yield* spend("heron", 3000, { project, parent: subagent });

      const everyone = yield* top();
      const limited = yield* top([project]);

      assert.match(everyone.tokens, [
        { session: hidden, tokens: 3211, subagents: { sessions: 3, tokens: 3210, cost: null } },
      ]);
      assert.equal(everyone.tokens.length, 1);
      assert.match(limited.tokens, [
        { session: main, project, tokens: 3210, subagents: { sessions: 2, tokens: 3200 } },
      ]);
      assert.equal(limited.tokens.length, 1);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "a session's cost includes the subagents the reader can see, and says when some of it isn't counted or priced",
  liveEffect(() =>
    Effect.gen(function* () {
      const { spend, top, cost } = yield* spentSessions;
      const project = ProjectId.make(randomUUID());
      const previous = [ProjectId.make(randomUUID())];

      const main = yield* spend("claude-opus-5-6", 1_000_000, { project });
      const subagent = yield* spend("claude-opus-5-6", 500_000, { project, parent: main });
      yield* spend("claude-opus-5-6", 50_000, { project, parent: subagent });
      yield* spend("claude-opus-5-6", 2_000_000, { project, previous, parent: main });
      yield* spend("claude-opus-5-6", 4_000_000, { project });

      assert.deepEqual(yield* cost(main), { known: 71, complete: true });
      assert.deepEqual(yield* cost(main, [project]), { known: 31, complete: true });

      for (const [projects, known] of [
        ["all", 71],
        [[project], 31],
      ] as const) {
        const { subagents = [] } = yield* top(projects);
        assert.match(subagents, [
          { session: main, wholeCost: { known, complete: true }, subagents: { cost: known - 20 } },
        ]);
        assert.equal(subagents.length, 1);
      }

      const unpriced = yield* spend("heron", 100, { project, parent: main });

      assert.deepEqual(yield* cost(main), { known: 71, complete: false });

      const alone = yield* spend("claude-opus-5-6", 1_000_000);
      yield* spend("claude-opus-5-6", 50_000, { parent: alone, counted: false });

      assert.deepEqual(yield* cost(alone), { known: 21, complete: false });
      assert.equal(yield* cost(unpriced), null);
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

test(
  "usage excludes other owners and clients without permission",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader, editor, owner, rpc, signIn } = hub;
      const session = SessionId.make(randomUUID());
      yield* history.append(machineId, {
        ...key,
        session,
        position,
        target: 2,
        pieces: [header, usage],
      });
      assert.match(yield* readTokens(hub, reader.client), [tokens]);
      assert.equal((yield* Effect.flip(editor.client("Usage", usageRead)))._tag, "Denied");

      const other = yield* rpc(yield* signIn("other"), { _tag: "Usage", ...usageRead });
      assert.match(other.value, { groups: [], total: { sessions: 0, output: 0 }, uncounted: 0 });

      yield* hub.setSessionAccess(owner, reader.id, false);
      assert.equal((yield* Effect.flip(reader.client("Usage", usageRead)))._tag, "Denied");
    }),
  ),
);

test(
  "usage for work without a project leaves out project work, and is empty for a reader limited to a project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader, project, owner, rpc } = hub;
      const upload = { ...key, position, target: 2, pieces: [header, usage] };
      yield* history.append(machineId, upload);
      yield* history.append(machineId, {
        ...upload,
        session: SessionId.make(randomUUID()),
        origin: { ...origin, folder: "/elsewhere", repository: null },
      });
      assert.equal((yield* readTokens(hub, reader.client)).length, 2);

      const unassigned = yield* readTokens(hub, reader.client, { project: null });
      assert.match(unassigned, [{ id: null, sessions: 1, ...tokens }]);
      assert.equal(unassigned.length, 1);

      const limited = yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.equal(limited.outcome, "Success");
      assert.match(yield* readTokens(hub, reader.client), [{ id: project, sessions: 1 }]);
      assert.deepEqual(yield* readTokens(hub, reader.client, { project: null }), []);
    }),
  ),
);

const settings = (at: string, branch: string) =>
  ({ kind: "settings", key: at, at, branch }) as const;

for (const listError of [false, true]) {
  test(
    `branch usage links one visible upstream pull request when the renamed fork's list is ${listError ? "unavailable" : "available"}`,
    liveEffect(() => {
      const token = "github_pat_seed";
      const fork = "bee";

      const { fetch } = testGithub(
        new Map([[token, fork]]),
        new Map([
          [
            "bee/old",
            {
              canonical: "bee/pump",
              listError,
              private: false,
              permission: "READ",
              open: [{ number: 8, branch: "personal", review: true }],
            },
          ],
          [
            "orchard/pump",
            {
              private: false,
              permission: "READ",
              open: [
                { number: 1, branch: "gates", fork, mine: true },
                { number: 2, branch: "two", fork, mine: true },
                { number: 3, branch: "restricted", fork },
                { number: 4, branch: "local", fork, mine: true },
                { number: 5, branch: "review", fork, review: true },
                { number: 6, branch: "gates", fork, review: true },
                { number: 7, branch: "personal", fork, mine: true },
              ],
            },
          ],
          ["meadow/pump", { private: false, open: [{ number: 2, branch: "two", fork }] }],
          ["orchard/other", { private: false, open: [{ number: 1, branch: "wrong", fork }] }],
        ]),
      );

      return Effect.gen(function* () {
        const hub = yield* setup;
        const { machineId, history, reader, owner, editor } = hub;
        yield* hub.signIn("visitor", "user");
        const bases = ["orchard/pump", "meadow/pump", "orchard/other"];
        const remote = (path: string) => ({ _tag: "Remote", host: "github.com", path }) as const;
        const local = { number: 1, url: "https://github.com/bee/pump/pull/1" };
        yield* hub.checkouts.replace({
          machineId,
          checkouts: [
            ...bases.map((path) => testCheckout("/work/" + path, remote(path))),
            testCheckout(folder, remote("bee/old")),
            {
              ...testCheckout("/work/bee/pump", remote("bee/pump")),
              github: {
                checkedAt: hub.now,
                defaultBranch: "main",
                remoteSha: "a",
                trackingSha: null,
                pullRequests: [],
                mergedPullRequests: [{ ...local, branch: "local", sha: "b" }],
              },
            },
          ],
        });
        yield* hub.feed.invalidate;
        yield* Effect.forkScoped(
          hub.keepReadingGithub.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
        );
        const headers = { cookie: owner };
        yield* Effect.forkScoped(
          Stream.runDrain(hub.dashboard.StayPresent(undefined, { headers })),
        );
        yield* hub.dashboard
          .ConnectGithub({ owner: null, token }, { headers })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
        yield* hub.feed.watch("admin").pipe(
          Stream.filter(
            ({ repositories }) =>
              repositories.filter((repo) => repo.github).length ===
              bases.length + (listError ? 0 : 1),
          ),
          Stream.runHead,
        );

        const source = ProjectId.make(randomUUID());
        const upstream = ProjectId.make(randomUUID());
        yield* hub.create(source, editor.client, "remote:github.com/bee/old");
        yield* hub.create(upstream, editor.client, "remote:github.com/orchard/pump");
        yield* execute(editor.client, {
          _tag: "AddReference",
          projectId: hub.project,
          commandId: randomUUID(),
          linkId: randomUUID(),
          target: { _tag: "Folder", machineId, path: folder },
          label: "Folder",
          purpose: "Work",
        });

        const branches = ["gates", "two", "restricted", "local", "wrong", "review", "personal"];
        const at = (i: number) => `2026-06-03T10:0${i}:00.000Z`;
        const pieces = [header, ...branches.map((branch, i) => response(branch, at(i), 1))];

        const saved = yield* history.append(machineId, {
          ...hub.claude,
          origin: { ...origin, repository: remote("bee/old") },
          position: hub.position,
          target: pieces.length,
          pieces,
        });

        assert(saved._tag === "Position");
        yield* history.activity(machineId, {
          ...hub.claude,
          transcript: saved.position,
          rows: branches.map((branch, i) => settings(at(i), branch)),
        });
        yield* hub.usageCounter.countStale;

        const links = reader
          .client("Usage", { ...usageRead, by: "branch" })
          .pipe(
            Effect.map(({ groups }) =>
              Object.fromEntries(
                groups.map(({ id, pullRequest }) => [id?.split(":").at(-1) ?? "", pullRequest]),
              ),
            ),
          );

        const shared = { number: 7, url: "https://github.com/orchard/pump/pull/7" };
        assert.deepEqual(yield* links, {
          personal: shared,
          gates: { number: 1, url: "https://github.com/orchard/pump/pull/1" },
          two: undefined,
          restricted: undefined,
          review: undefined,
          local,
          wrong: undefined,
        });

        yield* hub.dashboard
          .LinkGithub({ username: "gardener" }, { headers })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
        assert.match(yield* links, {
          gates: undefined,
          restricted: undefined,
          personal: listError ? shared : { number: 8, url: "https://github.com/bee/pump/pull/8" },
          review: { number: 5, url: "https://github.com/orchard/pump/pull/5" },
        });

        for (const [revision, project] of [
          [2, source],
          [3, upstream],
        ] as const) {
          const limited = yield* hub.rpc(owner, {
            _tag: "Update",
            id: reader.id,
            revision,
            projects: [hub.project, project],
            historyRead: true,
            label: "Planner",
          });

          assert.equal(limited.outcome, "Success");
          assert.match(yield* links, { review: undefined, local: undefined });
        }
      });
    }),
  );
}

test(
  "each response counts towards the branch recorded when it ran, which can arrive after it was counted",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, position, reader } = hub;

      const saved = yield* history.append(machineId, {
        ...hub.claude,
        position,
        target: 5,
        pieces: [
          header,
          response("one", "2026-06-03T10:00:00Z", 1),
          response("two", "2026-06-03T10:01:00Z", 2),
          response("three", "2026-06-03T10:02:00Z", 4),
          response("four", "2026-06-03T10:03:00Z", 8),
        ],
      });

      assert(saved._tag === "Position");

      const outputs = Effect.fnUntraced(function* (filters: UsageFilters = {}) {
        yield* hub.usageCounter.countStale;
        const report = yield* reader.client("Usage", { ...usageRead, by: "branch", ...filters });

        return Object.fromEntries(report.groups.map(({ id, output }) => [String(id), output]));
      });

      assert.deepEqual(yield* outputs(), { null: 15 });

      yield* history.activity(machineId, {
        ...hub.claude,
        transcript: saved.position,
        rows: [
          settings("2026-06-03T10:00:00.000Z", "main"),
          settings("2026-06-03T10:01:00.000Z", "feat/gates"),
          settings("2026-06-03T10:03:00.000Z", "HEAD"),
        ],
      });

      const gates = BranchKey.make(`${orchard}:feat/gates`);
      assert.deepEqual(yield* outputs(), { [`${orchard}:main`]: 1, [gates]: 6, null: 8 });
      assert.deepEqual(yield* outputs({ branch: gates }), { [gates]: 6 });
      assert.deepEqual(yield* outputs({ branch: null }), { null: 8 });

      const reread = { ...hub.claude, transcript: saved.position };

      const partial = yield* history.activity(machineId, {
        ...reread,
        rows: [settings("2026-06-03T10:00:00.000Z", "main")],
        events: 1,
        chain: "b".repeat(32),
      });

      assert(partial._tag === "Position");
      assert.deepEqual(yield* outputs(), { [`${orchard}:main`]: 1, [gates]: 6, null: 8 });

      yield* history.activity(machineId, {
        ...reread,
        from: partial.position,
        rows: [{ kind: "turn", key: "one", event: 1 }],
        chain: "c".repeat(32),
      });

      assert.deepEqual(yield* outputs(), { [`${orchard}:main`]: 15 });

      const again = yield* history.append(machineId, {
        ...hub.claude,
        position,
        target: 5,
        pieces: [
          header,
          ...["five", "six", "seven", "eight"].map((message) =>
            response(message, "2026-06-03T10:02:00Z", 4),
          ),
        ],
      });

      assert(again._tag === "Position");
      assert.deepEqual(yield* outputs(), { null: 16 });

      yield* history.activity(machineId, {
        ...hub.claude,
        transcript: again.position,
        rows: [],
      });
      assert.deepEqual(yield* outputs(), { null: 16 });
    }),
  ),
);

const codexTurn = (command: string, minute: number) => {
  const at = `2026-06-03T10:0${minute}:00Z`;
  const last = { input: 0, cached: 0, output: 1, reasoning: 0 };

  return [
    line({
      ...common,
      at,
      kind: "call",
      call: `call-${minute}`,
      name: "exec_command",
      body: JSON.stringify({ cmd: command }),
    }),
    line({
      ...common,
      at,
      kind: "usage",
      model: "swift",
      request: null,
      last,
      total: { ...last, output: minute + 1 },
    }),
  ];
};

for (const { command, moves } of [
  { command: "git switch -c feat/gates", moves: true },
  { command: "rg 'git switch' docs", moves: false },
]) {
  test(
    `Codex usage after "${command}" ${moves ? "has an unknown branch" : "stays on the session's first branch"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, machineId, position, reader } = hub;
        const pieces = [header, ...codexTurn("ls", 0), ...codexTurn(command, 1)];

        const saved = yield* history.append(machineId, {
          ...hub.key,
          position,
          target: pieces.length,
          pieces,
        });

        assert(saved._tag === "Position");
        yield* history.activity(machineId, {
          ...hub.key,
          transcript: saved.position,
          rows: [settings("2026-06-03T10:00:00.000Z", "main")],
        });
        yield* hub.usageCounter.countStale;
        const { groups } = yield* reader.client("Usage", { ...usageRead, by: "branch" });

        assert.deepEqual(
          Object.fromEntries(groups.map(({ id, output }) => [id, output])),
          moves ? { [`${orchard}:main`]: 1, null: 1 } : { [`${orchard}:main`]: 2 },
        );
      }),
    ),
  );
}

test(
  "a branch names its newest known pull request, unless the reader can't see the repository",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, position, reader, owner, rpc } = hub;
      const folderOnly = ProjectId.make(randomUUID());
      yield* hub.create(folderOnly, hub.editor.client, "remote:example.test/meadow");
      yield* execute(hub.editor.client, {
        _tag: "AddReference",
        projectId: folderOnly,
        commandId: randomUUID(),
        linkId: randomUUID(),
        target: { _tag: "Folder", machineId, path: folder },
        label: "Folder",
        purpose: "Work",
      });
      const url = (number: number) => `https://example.test/orchard/pull/${number}`;

      yield* hub.scan("orchard", "Repositories", {
        defaultBranch: "main",
        remoteSha: "a",
        trackingSha: null,
        pullRequests: [
          { number: 9, title: "Gates", url: url(9), branch: "fork:feat/gates", draft: false },
        ],
        mergedPullRequests: [3, 7].map((number) => ({
          number,
          url: url(number),
          branch: "feat/gates",
          sha: "b",
        })),
        checkedAt: hub.now,
      });

      const saved = yield* history.append(machineId, {
        ...hub.claude,
        position,
        target: 2,
        pieces: [header, response("one", "2026-06-03T10:00:00Z", 1)],
      });

      assert(saved._tag === "Position");
      yield* history.activity(machineId, {
        ...hub.claude,
        transcript: saved.position,
        rows: [settings("2026-06-03T10:00:00.000Z", "feat/gates")],
      });
      yield* hub.usageCounter.countStale;

      const pullRequests = reader
        .client("Usage", { ...usageRead, by: "branch" })
        .pipe(Effect.map(({ groups }) => groups.map(({ pullRequest }) => pullRequest)));

      assert.deepEqual(yield* pullRequests, [{ number: 7, url: url(7) }]);

      const limited = yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [folderOnly],
        historyRead: true,
        label: "Planner",
      });

      assert.equal(limited.outcome, "Success");
      assert.deepEqual(yield* pullRequests, [undefined]);
    }),
  ),
);

test(
  "every breakdown adds up to the same total, to the cent, with work in and out of projects and repositories",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, position, reader, owner, project, rpc } = hub;
      const meadow = "remote:example.test/meadow";

      const save = (
        place: Partial<typeof HistoryOrigin.Encoded>,
        pieces: readonly string[],
        tool: HistoryTool = "claude-code",
      ) => {
        const recording = { ...hub.key, tool, session: NativeSessionId.make(randomUUID()) };

        return history
          .append(machineId, {
            ...recording,
            position,
            target: pieces.length + 1,
            pieces: [header, ...pieces],
            origin: { ...origin, ...place },
          })
          .pipe(Effect.map((reply) => ({ recording, reply })));
      };

      const third = { uncached: 1111, cached: 3333, cacheWrite: 777, output: 333 };
      const shared = priced("shared", "claude-opus-5-6", third);

      yield* save({}, [shared, priced("one", "claude-haiku-5-5", third)]);
      const onBranch = yield* save({}, [shared, priced("two", "claude-sonnet-5-6", third)]);
      assert(onBranch.reply._tag === "Position");
      yield* history.activity(machineId, {
        ...onBranch.recording,
        transcript: onBranch.reply.position,
        rows: [settings("2026-06-03T09:00:00.000Z", "feat/gates")],
      });
      yield* save({ repository: { _tag: "Remote", host: "example.test", path: "meadow" } }, [
        priced("three", "claude-opus-5-6", third),
        priced("four", "heron", third),
        priced("five", "swift", third, "fast"),
      ]);
      yield* PriceStore.use(({ update }) =>
        update({
          model: "swift",
          price: { input: 3700, output: 19_000, cacheRead: null, cacheWrite: null },
        }),
      ).pipe(Effect.provide(PriceStore.layer.pipe(Layer.provide(hub.database))));
      const codexCounts = { input: 4444, cached: 3333, output: 333, reasoning: 0 };
      yield* save(
        { folder: "/elsewhere", repository: null },
        [
          line({
            ...common,
            at: "2026-06-05T10:00:00Z",
            turn: "turn-1",
            model: "gpt-5.5",
            kind: "usage",
            request: null,
            last: codexCounts,
            total: codexCounts,
          }),
        ],
        "codex",
      );
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set machine=${randomUUID()} where repository is null`,
      ).pipe(Effect.provide(hub.database));
      yield* hub.usageCounter.countStale;

      const reports = yield* Effect.forEach(UsageGrouping.literals, (by) =>
        reader.client("Usage", { ...usageRead, by }),
      );

      const [first] = reports;
      assert(first.total.cost !== null);
      assert(first.total.unpriced > 0);

      for (const { total, agents, groups, series } of reports) {
        assert.deepEqual(total, first.total);
        assert(groups.filter(({ cost }) => cost !== null).length > 1);

        for (const parts of [agents, groups, series]) {
          assert.equal(
            cents(parts.reduce((sum, { cost }) => sum + (cost ?? 0), 0)),
            cents(total.cost),
          );
          assert.equal(
            parts.reduce((sum, { unpriced }) => sum + unpriced, 0),
            total.unpriced,
          );
        }
      }

      const bySpeed = reports[UsageGrouping.literals.indexOf("speed")];
      assert.match(
        bySpeed?.groups.find(({ id }) => id === "fast"),
        { cost: 25.6447, extraForFast: 0 },
      );
      const byModel = reports[UsageGrouping.literals.indexOf("model")]?.groups;
      assert.equal(byModel?.find(({ id }) => id === "swift")?.cost, 25.6447);

      const byRepository = { by: "repository" } as const;

      const repositories = (yield* reader.client("Usage", { ...usageRead, ...byRepository }))
        .groups;

      assert.deepEqual(
        new Map(repositories.map(({ id, sessions }) => [id, sessions])),
        new Map([
          [orchard, 2],
          [meadow, 1],
          [null, 1],
        ]),
      );

      for (const { id, ...group } of repositories) {
        const repository = id === null ? null : RepositoryKey.make(id);
        const only = yield* reader.client("Usage", { ...usageRead, ...byRepository, repository });
        assert.deepEqual(only.total, group);
      }

      const limited = yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.equal(limited.outcome, "Success");
      const permitted = yield* reader.client("Usage", { ...usageRead, ...byRepository });
      assert.deepEqual(
        permitted.groups.map(({ id }) => id),
        [orchard],
      );
    }),
  ),
);

test(
  "a session uploaded again keeps its usage until the new upload is complete",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, claude, position, reader } = hub;

      const upload = Effect.fnUntraced(function* (target: number, pieces: readonly string[]) {
        const stored = yield* history.append(machineId, { ...claude, position, target, pieces });
        assert(stored._tag === "Position");

        return stored.position;
      });

      const one = response("one", "2026-06-03T10:00:00Z", 1);
      yield* upload(3, [header, one, response("two", "2026-06-03T11:00:00Z", 2)]);
      assert.match(yield* readTokens(hub, reader.client), [{ output: 3 }]);

      const half = yield* upload(4, [header, one]);
      assert.match(yield* readTokens(hub, reader.client), [{ output: 3 }]);

      const three = response("three", "2026-06-03T12:00:00Z", 4);
      const rest = { ...claude, target: 4, position: half, pieces: [three, correction] };
      assert.equal((yield* history.append(machineId, rest))._tag, "Position");
      assert.match(yield* readTokens(hub, reader.client), [{ output: 5 }]);
    }),
  ),
);

test(
  "a later completed Claude response replaces the earlier progress count",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, claude, position, reader } = hub;

      for (const [at, output] of [
        ["2026-06-03T10:00:00Z", 1],
        ["2026-06-03T10:00:02Z", 41],
      ] as const) {
        yield* history.append(machineId, {
          ...claude,
          session: NativeSessionId.make(randomUUID()),
          position,
          target: 2,
          pieces: [header, response("one", at, output)],
        });
        assert.match(yield* readTokens(hub, reader.client), [{ input: 10, output }]);
      }
    }),
  ),
);

test(
  "an unfinished copy with the same time never replaces the finished response",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, claude, position, reader } = hub;

      const storedId = (session: typeof NativeSessionId.Type) =>
        hubSessionId("claude-code", { session, subagent: null });

      const [subagent, parent] = [randomUUID(), randomUUID()]
        .map((id) => NativeSessionId.make(id))
        .toSorted((left, right) => storedId(left).localeCompare(storedId(right)));

      for (const [session, output] of [
        [subagent, 16],
        [parent, 3548],
      ] as const) {
        assert(session);
        yield* history.append(machineId, {
          ...claude,
          session,
          position,
          target: 2,
          pieces: [header, response("one", "2026-06-03T10:00:00Z", output)],
        });
      }

      assert.match(yield* readTokens(hub, reader.client), [{ input: 10, output: 3548 }]);
    }),
  ),
);

test(
  "a day that repeats its midnight hour includes both",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, history, machineId, position, usageCounter, claude } = yield* setup;

      yield* history.append(machineId, {
        ...claude,
        position,
        target: 4,
        pieces: [
          header,
          response("before", "2025-11-02T03:59:00Z", 1),
          response("first", "2025-11-02T04:15:00Z", 2),
          response("second", "2025-11-02T05:15:00Z", 4),
        ],
      });
      yield* usageCounter.countStale;

      const day = yield* reader.client("Usage", {
        from: "2025-11-02",
        to: "2025-11-02",
        timeZone: "America/Havana",
        by: "model",
      });

      assert.deepEqual(day.series, [
        { start: "2025-11-02T00:00", id: "heron", tokens: 236, cost: null, unpriced: 236 },
      ]);
      assert.equal(day.total.output, 6);
    }),
  ),
);

test(
  "counting a copy waits for a write that changes both sessions holding it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* forkedSession;
      const { original, fork, machineId, database, usageCounter } = hub;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [machine] = yield* sql`select owner from machines where id=${machineId}`;
        const owner = UserId.make(String(machine?.owner));

        const change = ({ session }: typeof original) =>
          sql`update history_sessions set machine=machine
            where owner=${owner} and source_session=${session} returning session`;

        yield* overlapWrites(
          Effect.andThen(lockHistory(owner), change(original)),
          usageCounter.countStale,
          change(fork),
        );
      }).pipe(Effect.provide(database));

      assert.match(yield* readTokens(hub, hub.reader.client), [{ input: 30, output: 7 }]);
    }),
  ),
);

test(
  "an unreadable usage event leaves only its session waiting and a later pass retries it",
  testEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, position, claude, reader, database, usageCounter } = yield* setup;

      const session = hubSessionId(claude.tool, {
        ...claude,
        session: NativeSessionId.make(claude.session),
      });

      const at = "2026-06-03T10:00:00Z";

      const batch = {
        ...claude,
        position,
        target: 2,
        pieces: [header, response("shared", at, 3548)],
      };

      yield* history.append(machineId, batch);
      yield* history.append(machineId, {
        ...batch,
        session: randomUUID(),
        pieces: [header, response("shared", at, 16)],
      });
      yield* usageCounter.countStale;

      yield* history.append(machineId, { ...batch, pieces: [header, response("shared", at, 42)] });
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_events set details='{"model":"private-model"}'
          where session=${session} and kind='usage'`,
      ).pipe(Effect.provide(database));

      const logs: string[] = [];
      const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);
      yield* usageCounter.countStale.pipe(Effect.provide(logger));
      yield* usageCounter.countStale.pipe(Effect.provide(logger));
      assert.equal(logs.filter((entry) => entry.includes(session)).length, 1);
      assert(!logs.join("").includes("private-model"));
      assert.match(yield* reader.client("Usage", usageRead), {
        total: { sessions: 1, output: 16 },
        uncounted: 1,
      });

      yield* history.append(machineId, batch);
      yield* usageCounter.countStale;
      assert.match(yield* reader.client("Usage", usageRead), {
        total: { sessions: 1, output: 3548 },
        uncounted: 0,
      });
    }),
  ),
);

test(
  "responses outside the supported years use a valid time in the session",
  liveEffect(() =>
    Effect.gen(function* () {
      const report = yield* costs([
        response("early", "0000-01-01T00:00:00.000Z", 1),
        response("dated", "2026-06-03T10:00:00Z", 2),
        response("late", "+012345-01-01T00:00:00.000Z", 4),
        response("rollover", "9999-12-31T24:00:00.000Z", 8),
      ]);

      assert.match(report, { total: { sessions: 1, output: 15 }, uncounted: 0 });
    }),
  ),
);

test(
  "a missing events table fails the pass without hiding a later decoding error",
  testEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, position, key, database, usageCounter } = yield* setup;
      yield* history.append(machineId, { ...key, position, target: 2, pieces: [header, usage] });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`alter table history_events rename to unavailable_events`;
        yield* sql`update history_sessions set counted_chain=null`;
      }).pipe(Effect.provide(database));
      assert.equal((yield* Effect.flip(usageCounter.countStale))._tag, "SqlError");

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`alter table unavailable_events rename to history_events`;
        yield* sql`update history_events set details='{}' where kind='usage'`;
      }).pipe(Effect.provide(database));

      const logs: string[] = [];
      const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);
      yield* usageCounter.countStale.pipe(Effect.provide(logger));
      assert(logs.some((entry) => entry.includes(key.session) && entry.includes("SchemaError")));
    }),
  ),
);

test(
  "DeepSeek counts each message once and prices cached input separately at the Fireworks rate",
  liveEffect(() =>
    Effect.gen(function* () {
      const model = "accounts/fireworks/models/deepseek-v4p1-flash-1214";

      const report = line({
        ...common,
        at: "2026-06-03T10:00:00Z",
        kind: "usage",
        model,
        request: null,
        last: null,
        total: null,
        response: {
          message: "one",
          uncached: 1_000_000,
          cached: 2_000_000,
          cacheWrite: 250_000,
          output: 100_000,
          reasoning: null,
        },
      });

      const { groups } = yield* costs([report, report], "deepseek");
      assert.match(groups, [
        {
          id: model,
          input: 1_000_000,
          cacheRead: 2_000_000,
          cacheWrite: 250_000,
          unpriced: 250_000,
          output: 100_000,
          reasoning: null,
        },
      ]);
      assert.equal(cents(groups[0]?.cost), 0.216);
    }),
  ),
);

test(
  "a priced DeepSeek session with unreported subagent usage has only a partial cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const { key, position, machineId, history, reader, usageCounter } = yield* setup;
      const parent = NativeSessionId.make(randomUUID());

      for (const session of [parent, NativeSessionId.make(randomUUID())]) {
        const own = session === parent;

        const report = line({
          ...common,
          kind: "usage",
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
          at: "2026-06-03T10:00:00Z",
          request: null,
          last: null,
          total: null,
          response: {
            message: session,
            uncached: own ? 1_000_000 : null,
            output: own ? 0 : null,
            cached: null,
            cacheWrite: null,
            reasoning: null,
          },
        });

        const saved = yield* history.append(machineId, {
          ...key,
          tool: "deepseek",
          session,
          origin: { ...origin, parent: own ? null : parent },
          position,
          target: 2,
          pieces: [header, report],
        });

        assert.equal(saved._tag, "Position");
      }

      yield* usageCounter.countStale;
      const session = hubSessionId("deepseek", { session: parent, subagent: null });
      assert.match(yield* reader.client("Outline", { session }), {
        tokens: { known: 1_000_000, complete: true },
        cost: { known: 0.15, complete: false },
      });
    }),
  ),
);

test(
  "Grok Build counts a copied run once and includes reasoning in the output price",
  liveEffect(() =>
    Effect.gen(function* () {
      const reports = recorded["grok-build"].filter(({ kind }) => kind === "usage").map(line);
      const { groups } = yield* costs([...reports, ...reports], "grok-build");

      assert.match(groups, [
        { id: "grok-4.7", input: 100, cacheRead: 80, output: 20, reasoning: 7, unpriced: 0 },
      ]);
      assert.equal(cents(groups[0]?.cost), 0.00036);
    }),
  ),
);

test(
  "a Pi session's tokens match what Pi reported for it, and work with no named model has no cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const reports = recorded.pi
        .filter(({ kind }) => kind === "usage")
        .map((report) => line({ ...report, at: report.at.replace("2026-12-24", "2026-06-03") }));

      const { groups, total } = yield* costs(reports, "pi");

      assert.match(total, { input: 1085, output: 230, cacheRead: 550, cacheWrite: 50 });
      assert.deepEqual(
        Object.fromEntries(groups.map(({ id, unpriced, cost }) => [id, [unpriced, cents(cost)]])),
        {
          "claude-opus-5-5": [0, 0.007138],
          "claude-haiku-4-5": [0, 0.00005],
          null: [394, null],
        },
      );
    }),
  ),
);

test(
  "an OpenCode session's tokens match its own statistics plus its compaction, and a local model has no cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const reports = recorded.opencode
        .filter(({ kind }) => kind === "usage")
        .map((report) => line({ ...report, at: report.at.replace("2026-12-24", "2026-06-03") }));

      const { groups, total } = yield* costs(reports, "opencode");
      const statistics = { input: 3510, output: 263, cacheRead: 7900, cacheWrite: 0 };
      const compaction = { input: 900, output: 70 };

      assert.match(total, {
        ...statistics,
        input: statistics.input + compaction.input,
        output: statistics.output + compaction.output,
      });
      assert.deepEqual(
        Object.fromEntries(groups.map(({ id, unpriced, cost }) => [id, [unpriced, cents(cost)]])),
        { "claude-opus-5-5": [0, 0.02084], "local/coder": [1239, null] },
      );
    }),
  ),
);

test(
  "a Kimi Code session and its fork cost Kimi's list prices once, with cache writes at the input price",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const reports = recorded["kimi-code"]
        .filter(({ kind }) => kind === "usage")
        .map((report) => line({ ...report, at: report.at.replace("2026-12-18", "2026-06-03") }));

      for (const session of [randomUUID(), randomUUID()]) {
        yield* hub.history.append(hub.machineId, {
          ...hub.key,
          tool: "kimi-code",
          session: NativeSessionId.make(session),
          position: hub.position,
          target: reports.length + 1,
          pieces: [header, ...reports],
        });
      }

      yield* hub.usageCounter.countStale;
      const { groups, total } = yield* hub.reader.client("Usage", { ...usageRead, by: "model" });

      assert.match(total, { input: 4_992, cacheRead: 14_650, cacheWrite: 300, output: 361 });
      assert.deepEqual(Object.fromEntries(groups.map(({ id, cost }) => [id, cents(cost)])), {
        "kimi-code/k3": 0.024096,
        "kimi-code/k3.2-flash": 0.000157,
      });
    }),
  ),
);

test(
  "ZCode counts the original and fork once, including background work and reasoning within output",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const pieces = recorded.zcode.map((event) => line(event));

      for (const session of [randomUUID(), randomUUID()]) {
        yield* hub.history.append(hub.machineId, {
          ...hub.key,
          tool: "zcode",
          session: NativeSessionId.make(session),
          position: hub.position,
          target: pieces.length,
          pieces,
        });
      }

      yield* hub.usageCounter.countStale;
      const { groups, total } = yield* hub.reader.client("Usage", { ...usageRead, by: "model" });

      assert.match(total, { input: 1200, cacheRead: 700, cacheWrite: 100, output: 200 });
      assert.deepEqual(
        groups.map(({ id, cost }) => [id, cents(cost)]),
        [["zai/glm-5.3", 0.002882]],
      );
    }),
  ),
);

test(
  "Antigravity's Gemini replies cost Google's list prices, and Gemini 3.1 Pro costs more past 200,000 tokens",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const report = (model: string, message: string, uncached: number) =>
        line({
          kind: "usage",
          at: "2026-06-03T09:00:00.000Z",
          model,
          turn: null,
          request: null,
          last: null,
          total: null,
          response: {
            message,
            uncached,
            cached: 100_000,
            cacheWrite: 0,
            output: 1_000,
            reasoning: 0,
          },
        });

      const reports = [
        report("gemini-3.8-flash", "flash", 200_000),
        report("gemini-3.5-flash", "flash35", 200_000),
        report("gemini-4-hydrogen", "hydrogen", 200_000),
        report("gemini-hydrogen", "named-hydrogen", 200_000),
        report("gemini-3.1-pro", "short", 100_000),
        report("gemini-3.1-pro", "long", 100_001),
      ];

      yield* hub.history.append(hub.machineId, {
        ...hub.key,
        tool: "antigravity",
        position: hub.position,
        target: reports.length + 1,
        pieces: [header, ...reports],
      });
      yield* hub.usageCounter.countStale;
      const { groups } = yield* hub.reader.client("Usage", { ...usageRead, by: "model" });

      assert.deepEqual(Object.fromEntries(groups.map(({ id, cost }) => [id, cents(cost)])), {
        "gemini-3.1-pro": 0.690004,
        "gemini-3.8-flash": 0.3225,
        "gemini-3.5-flash": 0.324,
        "gemini-4-hydrogen": 0.315,
        "gemini-hydrogen": 0.315,
      });
    }),
  ),
);

test(
  "a priced model reached through another provider has tokens and no cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const report = {
        ...common,
        at: "2026-06-03T10:00:00Z",
        kind: "usage",
        model: "github-copilot/claude-opus-5-6",
        request: null,
        last: null,
        total: null,
        response: {
          message: "pi:0000000a:2026-06-03T10:00:00.000Z",
          uncached: 100,
          cached: 0,
          cacheWrite: 0,
          output: 20,
          reasoning: null,
        },
      };

      const { groups } = yield* costs([line(report)], "pi");

      assert.match(groups, [
        { id: report.model, input: 100, output: 20, unpriced: 120, cost: null },
      ]);
    }),
  ),
);

for (const split of [false, true]) {
  test(
    `Codex copies from mixed agent versions count once across changed turns with ${split ? "a split rise" : "a single response"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, machineId, key, position, reader } = hub;

        const upload = Effect.fnUntraced(function* (
          day: number,
          finalTurn: string,
          identified: boolean = false,
        ) {
          const session = NativeSessionId.make(randomUUID());
          const at = `2026-06-0${day}T10:00:00Z`;
          const counts = (n: number) => ({ input: 10 * n, output: n, cached: 2 * n, reasoning: 0 });

          const report = (name: string, input: number, total: number | null, turn: string) =>
            line({
              at,
              turn,
              model: "gpt-5",
              kind: "usage",
              request: null,
              last: counts(input),
              total: total === null ? null : counts(total),
              ...(identified && { responseId: name }),
            });

          const pieces = [
            header,
            line({ ...common, kind: "user", at, body: "Price a pump" }),
            ...(split
              ? [report("resp-a", 1, 1, "start"), report("resp-b", 2, null, "middle")]
              : []),
            report("resp-c", 3, split ? 6 : 3, finalTurn),
          ];

          const result = yield* history.append(machineId, {
            ...key,
            session,
            position,
            target: pieces.length,
            pieces,
          });

          assert(result._tag === "Position");

          return SessionId.make(session);
        });

        const original = yield* upload(1, "first");

        const expectedTokens = split
          ? { input: 48, cacheRead: 12, output: 6 }
          : { input: 24, cacheRead: 6, output: 3 };

        assert.match(yield* readTokens(hub, reader.client), [expectedTokens]);
        const fork = yield* upload(2, "retimed", true);
        yield* readTokens(hub, reader.client);
        yield* upload(3, "first", true);
        const expected = yield* readTokens(hub, reader.client);
        assert.match(expected, [expectedTokens]);

        const promptCost = (session: typeof SessionId.Type) =>
          reader
            .client("PromptTotals", { session })
            .pipe(Effect.map((rows) => rows.at(-1)?.cost?.known));

        const cost = yield* promptCost(original);
        assert(cost !== undefined && cost > 0);
        assert.equal(yield* promptCost(fork), undefined);

        const purge = yield* hub.rpc(hub.owner, {
          _tag: "Purge",
          session: original,
          otherCopies: 0,
        });

        assert.equal(purge.outcome, "Success");
        assert.deepEqual(yield* readTokens(hub, reader.client), expected);
        assert.equal(yield* promptCost(fork), cost);
      }),
    ),
  );
}

test(
  "a previously counted Codex session owns a response copied to a new turn after upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader } = hub;

      const upload = Effect.fnUntraced(function* (turn: string, day: number) {
        const session = NativeSessionId.make(randomUUID());
        const last = { input: 100, output: 10, cached: 20, reasoning: 1 };
        const at = `2026-06-0${day}T10:00:00Z`;

        const pieces = [
          header,
          line({ ...common, kind: "user", at, body: "Check a pump" }),
          line({
            at,
            turn,
            model: "gpt-5",
            kind: "usage",
            responseId: "resp-before",
            request: null,
            last,
            total: last,
          }),
        ];

        const result = yield* history.append(machineId, {
          ...key,
          session,
          position,
          target: pieces.length,
          pieces,
        });

        assert.equal(result._tag, "Position");

        return session;
      });

      const original = yield* upload("original", 1);
      const expected = yield* readTokens(hub, reader.client);
      assert.match(expected, [{ input: 80, cacheRead: 20, output: 10 }]);
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(hub.database));
      const turnKey = JSON.stringify(["original", 100, 10]);
      yield* sql`delete from history_responses where session=${original} and key<>${turnKey}`;
      assert.deepEqual(
        yield* sql`select r.key,s.counted_chain=s.chain as counted from history_responses r join history_sessions s using(owner,session) where r.session=${original}`,
        [{ key: turnKey, counted: true }],
      );
      yield* sql`insert into pending_codex_counts select owner,session from history_sessions where session=${original}`;
      yield* markCodexCopies().pipe(Effect.provide(hub.database));
      yield* upload("new", 2);
      assert.deepEqual(yield* readTokens(hub, reader.client), expected);
    }),
  ),
);

for (const scenario of [
  "repeat",
  "model on repeat",
  "partial",
  "gap",
  "missing row",
  "changed turn",
  "unnamed request",
  "two gaps",
] as const) {
  test(
    `a Codex copy charges each request once (${scenario})`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, reader, machineId, key, position } = hub;

        const repeated = scenario === "repeat" || scenario === "model on repeat";

        const upload = Effect.fnUntraced(function* (day: number) {
          const at = `2026-06-0${day}T10:00:00Z`;

          const counts = (input: number) => ({
            input,
            output: input / 10,
            cached: 0,
            reasoning: 0,
          });

          const report = (name: string, last: number, total: number | null, identified = true) =>
            line({
              ...common,
              at,
              kind: "usage",
              turn:
                (repeated || scenario === "changed turn" || scenario === "two gaps") && day === 2
                  ? "new"
                  : "turn",
              model: scenario === "model on repeat" && day === 1 && identified ? null : "gpt-5",
              request: null,
              ...(identified && { responseId: name }),
              last: counts(last),
              total: total === null ? null : counts(total),
            });

          const a = report("a", 10, 10);

          const b = report(
            "b",
            20,
            scenario === "gap" || scenario === "partial" ? null : 30,
            scenario !== "unnamed request",
          );

          const c = report("c", 30, 60);

          const earlierReports = {
            repeat: [report("a", 10, 10, false), a],
            "model on repeat": [a, report("a", 10, 10, false)],
            partial: [c],
            gap: [a, c],
            "missing row": [a, c],
            "changed turn": [a, c],
            "unnamed request": [a, c],
            "two gaps": [a, c],
          };

          const copiedReports = repeated ? [a] : scenario === "two gaps" ? [a, c] : [a, b, c];

          const events = day === 1 ? earlierReports[scenario] : copiedReports;

          const session = NativeSessionId.make(randomUUID());

          const pieces = [
            header,
            line({ ...common, kind: "user", at, body: "Drain the pool" }),
            ...events,
          ];

          const saved = yield* history.append(machineId, {
            ...key,
            session,
            position,
            pieces,
            target: pieces.length,
          });

          assert.equal(saved._tag, "Position");

          return SessionId.make(session);
        });

        const earlier = yield* upload(1);
        yield* readTokens(hub, reader.client);
        const copy = yield* upload(2);
        const charged = yield* readTokens(hub, reader.client);
        assert.equal(
          charged.reduce((sum, row) => sum + row.input, 0),
          repeated ? 10 : 60,
        );

        if (scenario !== "two gaps") {
          assert.equal(charged.length, 1);
        }

        const promptCost = (session: typeof SessionId.Type) =>
          reader
            .client("PromptTotals", { session })
            .pipe(Effect.map((rows) => rows.at(-1)?.cost?.known));

        if (repeated) {
          assert(charged[0]?.cost);
          assert(yield* promptCost(earlier));
          assert.equal(yield* promptCost(copy), undefined);
        }

        if (scenario === "changed turn") {
          const purge = yield* hub.rpc(hub.owner, { _tag: "Purge", session: copy, otherCopies: 0 });
          assert.equal(purge.outcome, "Success");
          const restored = yield* readTokens(hub, reader.client);
          assert.equal(
            restored.reduce((sum, row) => sum + row.input, 0),
            60,
          );
        }
      }),
    ),
  );
}

for (const scenario of ["mutual replays", "purged source", "late ID"] as const) {
  test(
    `Codex replays stop recounting when the available IDs settle (${scenario})`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, reader, machineId, key, position } = hub;
        const at = "2026-06-03T10:00:00Z";
        const counts = (input: number) => ({ input, output: input / 10, cached: 0, reasoning: 0 });

        const report = (
          responseId: string | undefined,
          turn: string,
          last: number,
          total: number,
        ) =>
          line({
            ...common,
            at,
            kind: "usage",
            model: "gpt-5",
            request: null,
            turn,
            ...(responseId && { responseId }),
            last: counts(last),
            total: counts(total),
          });

        const upload = Effect.fnUntraced(function* (reports: string[]) {
          const session = NativeSessionId.make(randomUUID());

          const pieces = [
            header,
            line({ ...common, kind: "user", at, body: "Inspect pipes" }),
            ...reports,
          ];

          const saved = yield* history.append(machineId, {
            ...key,
            session,
            position,
            pieces,
            target: pieces.length,
          });

          assert(saved._tag === "Position");

          return { session, position: saved.position };
        });

        if (scenario === "late ID") {
          const legacy = report(undefined, "shared", 10, 10);
          const source = yield* upload([report("x", "new", 10, 10), legacy]);
          yield* readTokens(hub, reader.client);
          yield* upload([legacy]);
          assert.match(yield* readTokens(hub, reader.client), [{ input: 20, output: 2 }]);

          const saved = yield* history.append(machineId, {
            ...key,
            ...source,
            target: 5,
            pieces: [report("x", "shared", 10, 10)],
          });

          assert.equal(saved._tag, "Position");
          assert.match(yield* readTokens(hub, reader.client), [{ input: 10, output: 1 }]);

          return;
        }

        if (scenario === "mutual replays") {
          yield* upload([
            report("x", "a", 10, 10),
            report("d", "b", 10, 20),
            report(undefined, "Kx", 10, 10),
            report("z", "Kz", 10, 20),
          ]);
          yield* readTokens(hub, reader.client);
          yield* upload([
            report("z", "c", 10, 20),
            report("f", "e", 10, 30),
            report(undefined, "Kz", 10, 20),
            report("x", "r", 10, 30),
            report("x", "Kx", 10, 10),
          ]);
          const totals = yield* readTokens(hub, reader.client).pipe(Effect.timeout("5 seconds"));
          assert.match(totals, [{ input: 40, output: 4 }]);

          return;
        }

        const source = yield* upload([report("x", "start", 10, 10), report("c", "shared", 30, 60)]);
        yield* readTokens(hub, reader.client);
        yield* upload([
          report("c", "own", 30, 60),
          report("d", "next", 10, 70),
          report(undefined, "shared", 30, 60),
        ]);
        yield* readTokens(hub, reader.client);

        const purge = yield* hub.rpc(hub.owner, {
          _tag: "Purge",
          session: SessionId.make(source.session),
          otherCopies: 0,
        });

        assert.equal(purge.outcome, "Success");
        assert.match(yield* readTokens(hub, reader.client), [{ input: 70, output: 7 }]);
      }),
    ),
  );
}

for (const childFirst of [true, false]) {
  test(
    `a side question replay counts only in its parent when the ${childFirst ? "child" : "parent"} arrives first`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, machineId, claude, position, reader } = hub;
        const at = "2026-06-03T10:00:00Z";
        const session = NativeSessionId.make(claude.session);

        for (const child of [childFirst, !childFirst]) {
          const replay = response("original", at, 5).replace("request-original", "replay");

          const pieces = child
            ? [header, replay, response("own", at, 3)]
            : [header, response("original", at, 5)];

          yield* history.append(machineId, {
            ...claude,
            ...(child && { subagent: "abc123", origin: { ...origin, parent: session } }),
            position,
            target: pieces.length,
            pieces,
          });
          yield* hub.usageCounter.countStale;
        }

        assert.match(yield* readTokens(hub, reader.client), [{ input: 20, output: 8 }]);
      }),
    ),
  );
}

for (const childFirst of [true, false]) {
  test(
    `Claude keeps completed replies when the ${childFirst ? "subagent file" : "progress report"} arrives first`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* setup;
        const { history, machineId, claude, position, reader } = hub;
        const session = NativeSessionId.make(claude.session);

        const report = (
          message: string,
          request: string | null,
          input: number,
          output: number,
          progress = false,
        ) =>
          line({
            ...common,
            kind: "usage",
            model: "heron",
            request,
            at: output === 5 ? "2026-06-03T10:00:02Z" : "2026-06-03T10:00:01Z",
            ...(progress && { background: true }),
            claude: { message, uncached: input, cached: 0, cacheWrite: 0, output, reasoning: null },
            last: null,
            total: null,
          });

        for (const child of [childFirst, !childFirst]) {
          const pieces = child
            ? [
                header,
                report("original", "copy", 10, 3),
                report("progress", null, 10, 5),
                report("growing", "request", 40, 5),
              ]
            : [
                header,
                report("original", null, 10, 3),
                report("progress", null, 10, 1, true),
                report("growing", "request", 10, 1, true),
              ];

          yield* history.append(machineId, {
            ...claude,
            ...(child && { subagent: "abc123", origin: { ...origin, parent: session } }),
            position,
            target: pieces.length,
            pieces,
          });
          yield* hub.usageCounter.countStale;
        }

        assert.match(yield* readTokens(hub, reader.client), [{ input: 60, output: 13 }]);
      }),
    ),
  );
}
