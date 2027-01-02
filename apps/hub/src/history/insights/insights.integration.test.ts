import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { assert, test } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, origin, setup } from "../testHistory.ts";

const period = { from: "2026-06-10", to: "2026-06-10", timeZone: "UTC" };
const at = (seconds: number) => `2026-06-10T00:00:${String(seconds).padStart(2, "0")}.000Z`;
const model = "claude-opus-5-6";

const call = (id: string, second: number) =>
  line({ ...common, kind: "call", at: at(second), call: id, name: "Bash", body: "{}", model });

const result = (id: string, second: number) =>
  line({ ...common, kind: "result", at: at(second), call: id, body: "Done" });

const user = line({ ...common, kind: "user", at: at(0), body: "Test the orchard." });

const usage = line({
  ...common,
  kind: "usage",
  at: at(9),
  model,
  request: "one",
  last: null,
  total: null,
  claude: {
    message: "answer",
    uncached: 1000,
    cached: 0,
    cacheWrite: 0,
    output: 100,
    reasoning: null,
  },
});

const turn = {
  kind: "turn",
  key: "turn",
  event: 1,
  at: at(0),
  until: at(10),
  outcome: "finished",
} as const;

const measuredHub = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, claude, position, reader, callPreparer } = hub;

  const upload = Effect.fnUntraced(function* (
    events: readonly string[],
    rows: Parameters<typeof history.activity>[1]["rows"],
    {
      forkedFrom,
      covered,
      tool = claude.tool,
    }: { forkedFrom?: string; covered?: number; tool?: "codex" | "claude-code" | "deepseek" } = {},
  ) {
    const key = { ...claude, tool, session: randomUUID() };
    const pieces = [header, ...events];

    const saved = yield* history.append(machineId, {
      ...key,
      position,
      pieces,
      target: pieces.length,
      origin: { ...origin, forkedFrom: forkedFrom ?? null },
    });

    assert(saved._tag === "Position");

    const activity = yield* history.activity(machineId, {
      ...key,
      transcript: saved.position,
      ...(covered !== undefined && { events: covered }),
      rows,
    });

    assert(activity._tag === "Position");

    return { key, transcript: saved.position, from: activity.position };
  });

  return {
    ...hub,
    upload,
    prepare: callPreparer.prepareStale,
    read: reader.client("Insights", period),
  };
});

test(
  "parallel calls count once in a turn but keep their own duration, outcome and example",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader, project } = yield* measuredHub;
      yield* upload(
        [user, call("one", 1), call("two", 4), result("one", 6), result("two", 8), usage],
        [turn, { kind: "tool", key: "two", event: 3, outcome: "failed" }],
      );
      yield* prepare;
      const report = yield* read;
      const { time, tools, models } = report.current;
      const calls = yield* reader.client("Insights", { ...period, section: "tools" });
      const prompts = yield* reader.client("Insights", { ...period, section: "turns" });
      const filters = yield* reader.client("Insights", { ...period, section: "skills" });
      assert.deepEqual(calls.current, { time: [], models: [], tools });
      assert.deepEqual(prompts.current, { time, models, tools: [] });
      assert.deepEqual(filters.current, { time: [], models: [], tools: [] });
      assert.deepEqual(filters.repositories, report.repositories);
      assert.equal(report.uncounted, 0);
      assert.match(
        time.find((row) => row.by === "project"),
        { id: project, count: 1, timed: 1, duration: 10000, tools: 7000 },
      );
      assert.match(
        time.find((row) => row.by === "week"),
        { id: "2026-06-08", tools: 7000 },
      );
      assert.match(tools, [
        {
          count: 2,
          timed: 2,
          known: 2,
          failed: 1,
          duration: 9000,
          median: 4500,
          longest: { from: 2 },
          failure: { from: 3 },
        },
      ]);
      assert.match(models, [
        {
          model,
          count: 1,
          priced: 1,
          cost: 0.006,
          median: 10000,
          failed: 0,
          costliest: { from: 1 },
        },
      ]);
      assert.deepEqual(report.previous, { tools: [], time: [], models: [] });

      const shifted = yield* reader.client("Insights", {
        ...period,
        from: "2026-06-11",
        to: "2026-06-11",
      });

      assert.match(shifted.previous.tools, [{ count: 2 }]);
      assert.deepEqual(shifted.current.models, []);
    }),
  ),
);

test(
  "unknown outcomes and background or missing results do not become successful timed calls",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader } = yield* measuredHub;
      yield* upload(
        [
          user,
          call("one", 1),
          result("one", 4),
          call("two", 5),
          call("three", 6),
          result("three", 7),
        ],
        [
          turn,
          { kind: "tool", key: "one", event: 2, background: true },
          { kind: "tool", key: "three", event: 5, outcome: "timed-out" },
        ],
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(current.tools, [
        { count: 3, known: 1, timed: 1, failed: 1, duration: 1000, failure: { from: 5 } },
      ]);
      assert.match(
        current.time.find((row) => row.by === "total"),
        { count: 1, timed: 0, tools: 0 },
      );
      assert.match(current.models, [{ priced: 0, cost: null }]);
      assert.deepEqual(
        (yield* reader.client("Insights", { ...period, model: "unknown" })).current.tools,
        [],
      );
    }),
  ),
);

test(
  "a restricted reader sees only their copy, including its examples, and loses all access on revocation",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        reader,
        owner,
        project,
        create,
        editor,
        sql,
        rpc,
        upload,
        prepare,
        read,
        setSessionAccess,
      } = yield* measuredHub;

      const other = randomUUID();
      yield* create(other, editor.client, "remote:example.test/other");
      const events = [user, call("one", 1), result("one", 6)];
      const original = yield* upload(events, [turn]);
      yield* upload(events, [turn], { forkedFrom: original.key.session });
      yield* prepare;
      yield* sql`update history_sessions set project=${other} where source_session=${original.key.session}`;
      const both = yield* read;
      assert.match(both.current.tools, [{ count: 1 }]);
      assert.match(both.current.models, [{ count: 1 }]);
      const selected = yield* reader.client("Insights", { ...period, project });
      assert.deepEqual(selected.current, { time: [], tools: [], models: [] });

      const narrow = {
        _tag: "Update",
        id: reader.id,
        label: "Reports",
        historyRead: true,
        revision: 2,
        projects: [project],
      };

      assert.equal((yield* rpc(owner, narrow)).outcome, "Success");
      const allowed = yield* read;
      assert.match(allowed.current.tools, [{ count: 1 }]);
      assert.match(allowed.current.models, [{ count: 1 }]);
      assert.notEqual(
        allowed.current.tools[0]?.longest?.session,
        both.current.tools[0]?.longest?.session,
      );
      assert.equal(
        allowed.current.models[0]?.longest?.session,
        allowed.current.tools[0]?.longest?.session,
      );
      assert.equal(
        (yield* Effect.flip(reader.client("Insights", { ...period, project: other })))._tag,
        "Denied",
      );
      const none = yield* reader.client("Insights", { ...period, project: null });
      assert.deepEqual(none.current, { tools: [], time: [], models: [] });
      yield* setSessionAccess(owner, reader.id, false);
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
    }),
  ),
);

test(
  "partly read activity is visible in coverage even after its calls are prepared",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader } = yield* measuredHub;
      yield* upload([user, call("one", 1), result("one", 5)], [], { covered: 2 });
      yield* prepare;
      const report = yield* read;
      assert.match(report, { uncounted: 0, incomplete: true });
      assert.match(report.current.tools, [{ known: 0, count: 1 }]);
      assert.deepEqual(report.modelChoices, [model]);
      const selected = yield* reader.client("Insights", { ...period, model });
      assert.deepEqual(selected.current.tools, report.current.tools);
    }),
  ),
);

test(
  "failed turns count separately from completion time, and mixed models don't inherit one prompt price",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader } = yield* measuredHub;
      const second = "claude-sonnet-5-6";
      yield* upload(
        [
          user,
          call("one", 1),
          result("one", 2),
          line({ ...common, kind: "assistant", at: at(3), model: second, body: "Finished." }),
          line({ ...common, kind: "user", at: at(12), body: "Try again." }),
          call("second", 13),
          result("second", 15),
        ],
        [turn, { ...turn, key: "second", event: 5, at: at(12), until: at(16), outcome: "failed" }],
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.models.find((m) => m.model === null),
        { count: 1, cost: null, priced: 0 },
      );
      const filtered = yield* reader.client("Insights", { ...period, model });
      assert.match(filtered.current.models, [
        { model, count: 1, failed: 1, timed: 0, median: null, failure: { from: 5 } },
      ]);
      assert.match(
        filtered.current.time.find((row) => row.by === "total"),
        { tools: 2000, duration: 4000 },
      );
    }),
  ),
);

test(
  "a new prompt in progress does not change time, model or cost for the last finished turn",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, history, machineId } = yield* measuredHub;

      const ongoing = yield* upload(
        [
          user,
          call("one", 1),
          result("one", 6),
          usage.replace(at(9), at(10)),
          line({ ...common, kind: "user", at: at(10), body: "Check coverage." }),
          line({
            ...common,
            kind: "call",
            at: at(13),
            call: "two",
            name: "Bash",
            body: "{}",
            model: "claude-sonnet-5-6",
          }),
        ],
        [turn],
      );

      yield* prepare;
      const first = (yield* read).current;
      assert.match(first.models, [{ model, priced: 1, cost: 0.006 }]);
      assert.match(
        first.time.find((t) => t.by === "total"),
        { timed: 1, tools: 5000, duration: 10000 },
      );

      const completed = yield* history.activity(machineId, {
        ...ongoing.key,
        transcript: ongoing.transcript,
        from: ongoing.from,
        chain: "b".repeat(32),
        rows: [{ ...turn, key: "next", at: at(10), event: 5, until: at(20) }],
      });

      assert.equal(completed._tag, "Position");
      yield* prepare;
      const both = (yield* read).current;
      assert.equal(both.models.length, 2);
      assert.deepEqual(
        both.models.find((m) => m.model === model),
        first.models[0],
      );
    }),
  ),
);

test(
  "time split links point to the turns contributing most to each part",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;
      yield* upload(
        [
          user,
          call("one", 1),
          result("one", 9),
          line({ ...common, kind: "user", at: at(12), body: "Check coverage." }),
        ],
        [turn, { ...turn, key: "next", at: at(12), event: 4, until: at(25) }],
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.time.find((t) => t.by === "total"),
        { longest: { from: 4 }, longestTools: { from: 1 }, longestOther: { from: 4 } },
      );
    }),
  ),
);

test(
  "a Codex model switch before the next prompt leaves the previous turn's price intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, history, machineId } = yield* measuredHub;
      const first = "gpt-6.2-sol";
      const counts = { input: 1000, cached: 0, output: 1000, reasoning: 0 };
      const next = { turn: "next", model: "gpt-6.3-astra" };

      const ongoing = yield* upload(
        [
          line({ kind: "context", body: "/orchard", turn: turn.key, model: first, at: at(0) }),
          line({
            kind: "user",
            body: "Test the orchard.",
            turn: turn.key,
            model: first,
            at: at(1),
          }),
          line({
            kind: "usage",
            at: at(9),
            turn: turn.key,
            model: first,
            last: counts,
            total: counts,
            request: null,
          }),
          line({ ...next, kind: "context", body: "/orchard", at: at(11) }),
          line({ ...next, kind: "user", at: at(12), body: "Check coverage." }),
        ],
        [turn],
        { tool: "codex" },
      );

      yield* prepare;
      const before = (yield* read).current.models;
      assert.match(before, [{ model: first, priced: 1 }]);

      const completed = yield* history.activity(machineId, {
        ...ongoing.key,
        transcript: ongoing.transcript,
        from: ongoing.from,
        chain: "b".repeat(32),
        rows: [{ ...turn, key: "next", at: at(11), event: 4, until: at(20) }],
      });

      assert.equal(completed._tag, "Position");
      yield* prepare;
      const after = (yield* read).current.models;
      assert.deepEqual(
        after.find((m) => m.model === first),
        before[0],
      );
    }),
  ),
);

test(
  "a session that ended short stops showing as work in progress",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, position, prepare, read } = yield* measuredHub;

      yield* history.append(machineId, {
        ...claude,
        position,
        pieces: [header, user],
        target: 3,
        origin,
      });
      yield* prepare;
      assert.match(yield* read, { uncounted: 0, incomplete: true });

      yield* history.closeMissing(machineId, {
        tool: claude.tool,
        missing: [{ session: NativeSessionId.make(claude.session), subagent: null }],
      });
      assert.match(yield* read, { uncounted: 0, incomplete: false });
    }),
  ),
);

test(
  "prepared sessions without activity stop showing as work in progress",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, position, prepare, read, reader } = yield* measuredHub;

      const saved = yield* history.append(machineId, {
        ...claude,
        position,
        pieces: [header, user],
        target: 2,
        origin,
      });

      assert.equal(saved._tag, "Position");
      assert.match(yield* read, { uncounted: 1, incomplete: false });
      yield* prepare;
      assert.match(yield* read, {
        uncounted: 0,
        incomplete: true,
        current: { tools: [], models: [], time: [] },
      });
      assert.match(yield* reader.client("Insights", { ...period, agent: "codex" }), {
        uncounted: 0,
        incomplete: false,
      });
    }),
  ),
);

test(
  "out-of-period Codex originals suppress later copies but reused Claude IDs count again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;

      for (const tool of ["codex", "claude-code"] as const) {
        const earlier = (s: string) => s.replace("2026-06-10", "2026-06-07");
        const events = [user, call("same", 1), result("same", 2)];

        const original = yield* upload(
          events.map(earlier),
          [{ ...turn, at: earlier(turn.at), until: earlier(turn.until) }],
          { tool },
        );

        yield* upload(events, [turn], { tool, forkedFrom: original.key.session });
      }

      yield* prepare;
      const { current, previous } = yield* read;
      assert.match(current.tools, [{ agent: "claude-code", count: 1 }]);
      assert.match(current.models, [{ agent: "claude-code", count: 1 }]);
      assert.deepEqual(previous, { time: [], models: [], tools: [] });
    }),
  ),
);

test(
  "standalone foreground tools join the turn's overlapping calls without adding transcript calls",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;

      const search = {
        kind: "tool",
        key: "search",
        turn: turn.key,
        name: "web.search",
        at: at(2),
        until: at(7),
      } as const;

      yield* upload(
        [user, call("one", 5), result("one", 9)],
        [
          turn,
          search,
          { ...search, key: "nested", call: "one", at: at(0) },
          { ...search, key: "detached", background: true, until: at(10) },
        ],
        { tool: "codex" },
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.time.find((t) => t.by === "total"),
        { duration: 10000, tools: 7000 },
      );
      assert.match(current.tools, [{ count: 1, duration: 4000 }]);
    }),
  ),
);

test(
  "instant calls at either edge and inside a turn count as timed without adding elapsed time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;
      yield* upload(
        [
          user,
          call("first", 0),
          result("first", 0),
          call("middle", 5),
          result("middle", 5),
          call("last", 10),
          result("last", 10),
        ],
        [turn],
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.time.find((t) => t.by === "total"),
        { timed: 1, duration: 10000, tools: 0 },
      );
      assert.match(current.tools, [{ count: 3, timed: 3, duration: 0, median: 0 }]);
    }),
  ),
);

test(
  "a call that outlasts its turn contributes only the overlap to that turn",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;
      yield* upload([user, call("long", 6), result("long", 14)], [turn]);
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.time.find((t) => t.by === "total"),
        { timed: 1, duration: 10000, tools: 4000 },
      );
      assert.match(current.tools, [{ timed: 1, duration: 8000 }]);
    }),
  ),
);

test(
  "a late DeepSeek result without a start leaves the next turn's timing intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;
      yield* upload(
        [user, result("previous", 2), call("current", 3), result("current", 7)],
        [turn, { kind: "tool", key: "previous", turn: turn.key, until: at(2), outcome: "failed" }],
        { tool: "deepseek" },
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(
        current.time.find((t) => t.by === "total"),
        { timed: 1, duration: 10000, tools: 4000 },
      );
    }),
  ),
);

test(
  "successful and failed calls inherit only an unambiguous turn model",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* measuredHub;

      const reply = (name: string | null, second = 1) =>
        line({
          ...common,
          kind: "usage",
          model: name,
          at: at(second),
          request: null,
          last: null,
          total: null,
          response: {
            message: `reply-${second}`,
            uncached: 1,
            cached: 0,
            cacheWrite: 0,
            output: 3,
            reasoning: null,
          },
        });

      const unnamed = (id: string, second: number) =>
        line({
          ...common,
          kind: "call",
          call: id,
          at: at(second),
          name: "bash",
          body: "{}",
        });

      const pick = [unnamed("pick", 2), result("pick", 5)];

      const events = [user, reply("swift"), ...pick];

      const failure = {
        kind: "tool",
        key: "pick",
        event: 3,
        outcome: "failed",
        turn: turn.key,
      } as const;

      const options = { tool: "deepseek" } as const;
      yield* upload([...events, unnamed("sort", 6), result("sort", 8)], [turn, failure], options);
      yield* upload([...events, reply("heron", 7)], [turn, failure], options);
      yield* upload([user, reply(null), ...pick, reply("swift", 7)], [turn, failure], options);
      yield* upload(events, [turn, { ...failure, turn: "another-turn" }], options);
      yield* prepare;
      const selected = yield* reader.client("Insights", { ...period, model: "swift" });
      assert.match(selected.current.tools, [{ count: 2, known: 2, failed: 1, duration: 5000 }]);
      const unknown = yield* reader.client("Insights", { ...period, model: null });
      assert.match(unknown.current.tools, [{ count: 3, failed: 3 }]);
    }),
  ),
);

test(
  "a task notification cannot extend a completed Claude prompt's time or cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* measuredHub;
      yield* upload(
        [
          user,
          usage,
          line({
            ...common,
            kind: "user",
            body: "<task-notification>Done</task-notification>",
            at: at(10),
          }),
          call("later", 10),
          result("later", 16),
          usage.replaceAll("one", "two").replace(at(9), at(18)),
        ],
        [turn],
      );
      yield* prepare;
      const { current } = yield* read;
      assert.match(current.models, [{ model, priced: 1, cost: 0.006 }]);
      assert.match(
        current.time.find((t) => t.by === "total"),
        { duration: 10000, tools: 0 },
      );
    }),
  ),
);

test(
  "only unrestricted presets store reports, and every stored part matches its live read",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        upload,
        prepare,
        describer,
        usageCounter,
        reader,
        owner,
        project,
        rpc,
        sql,
        setSessionAccess,
      } = yield* measuredHub;

      const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const now = (value: string) => value.replaceAll(period.to, today);
      yield* upload([user, call("one", 1), result("one", 6), usage].map(now), [
        { ...turn, at: now(turn.at), until: now(turn.until) },
      ]);
      yield* prepare;
      yield* describer.describeUnread;
      yield* usageCounter.countStale;
      const live = { from: today, to: today, timeZone: "UTC" };
      const preset = { ...live, preset: "today" } as const;
      const saved = reader.client("StoredInsights", preset);
      const tools = yield* reader.client("Insights", { ...live, section: "tools" });
      assert.match(tools.current.tools, [{ count: 1 }]);
      yield* reader.client("Insights", { ...preset, section: "tools", project: null });
      yield* reader.client("Insights", { ...preset, section: "tools", from: "2025-01-01" });
      assert.deepEqual(yield* saved, {});
      const overview = yield* reader.client("InsightOverview", live);
      assert.match(overview, { current: { tokens: 1100 }, uncounted: 0 });
      const turns = yield* reader.client("Insights", { ...live, section: "turns" });
      const filters = yield* reader.client("Insights", { ...live, section: "skills" });
      const skills = yield* reader.client("SkillInsights", live);
      assert.deepEqual(yield* reader.client("InsightOverview", preset), overview);
      assert.deepEqual(yield* reader.client("SkillInsights", preset), skills);

      for (const section of ["turns", "tools", "skills"] as const) {
        yield* reader.client("Insights", { ...preset, section });
      }

      assert.deepEqual(yield* saved, { overview, tools, turns, skills });
      assert.deepEqual(yield* reader.client("StoredInsights", { ...preset, tab: "skills" }), {
        skills,
        filters,
      });
      assert.deepEqual(yield* reader.client("StoredInsights", { ...preset, tab: "tools" }), {
        tools,
      });
      assert.deepEqual(yield* reader.client("StoredInsights", { ...preset, project: null }), {});
      assert.deepEqual(
        yield* reader.client("StoredInsights", { ...preset, timeZone: "Europe/Paris" }),
        {},
      );
      yield* sql`update insight_reports set report='unreadable' where part='tools'`;
      yield* sql`update insight_reports set version='older' where part='overview'`;
      yield* sql`update insight_reports set report=${JSON.stringify({ filters: { ...filters, obsolete: true } })}
        where part='filters'`;
      assert.deepEqual(yield* saved, { turns, skills });
      assert.deepEqual(yield* reader.client("StoredInsights", { ...preset, tab: "skills" }), {
        skills,
      });
      assert.equal((yield* sql`select 1 from insight_reports where report is null`).length, 3);
      yield* reader.client("Insights", { ...preset, section: "tools" });
      assert.deepEqual(yield* saved, { turns, skills, tools });

      const narrow = {
        _tag: "Update",
        id: reader.id,
        label: "Reports",
        historyRead: true,
        revision: 2,
        projects: [project],
      };

      assert.equal((yield* rpc(owner, narrow)).outcome, "Success");
      assert.deepEqual(yield* saved, {});
      yield* reader.client("InsightOverview", preset);
      assert.deepEqual(yield* sql`select report from insight_reports where part='overview'`, [
        { report: null },
      ]);
      yield* setSessionAccess(owner, reader.id, false);
      assert.equal((yield* Effect.flip(saved))._tag, "Denied");
    }),
  ),
);
