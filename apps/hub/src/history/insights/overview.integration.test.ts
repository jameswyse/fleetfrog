import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { totalTokens } from "@fleetfrog/protocol/domain/usage";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "../testSessions.ts";

const period = { from: "2026-06-10", to: "2026-06-10", timeZone: "Australia/Brisbane" };
const started = "2026-06-09T13:59:00.000Z";
const midnight = "2026-06-09T14:00:00.000Z";
const finished = "2026-06-09T14:02:00.000Z";
const model = "gpt-6.2-sol";
const counts = { input: 1000, cached: 300, output: 45, reasoning: 3 };

const session = {
  at: started,
  events: [
    { kind: "user", body: "Check the orchard", at: started },
    { kind: "usage", at: finished, model, request: null, last: counts, total: counts },
    { kind: "assistant", body: "Done", at: finished },
  ],
};

test(
  "working time splits at local midnight and both periods count the active conversation once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, project, otherProject, usageCounter, sql, account } =
        yield* sessionLibrary;

      const [first, copy] = yield* record([session, session]);
      yield* sql`update history_sessions set copy_of=${copy} where session=${first}`;
      yield* sql`insert into history_threads(owner,session,thread,current)
        values (${account},${first},'t3-code:orchard',true)`;
      yield* usageCounter.countStale;
      const { current, previous, days } = yield* reader.client("InsightOverview", period);

      const active = yield* reader.client("SessionCounts", {
        activeFrom: midnight,
        activeTo: "2026-06-10T14:00:00.000Z",
      });

      assert(active);
      assert.equal(
        current.sessions,
        active.reduce((sum, row) => sum + row.sessions, 0),
      );
      assert.match(current, { sessions: 1, threads: 1, worked: 120000 });
      assert.match(previous, { sessions: 1, threads: 1, worked: 60000, tokens: 0, cost: null });
      assert.match(days, [{ start: period.from, worked: 120000 }]);
      yield* record([
        { ...session, project: otherProject },
        { ...session, tool: "claude-code" },
      ]);
      yield* usageCounter.countStale;

      const broader = yield* reader.client("SessionCounts", {
        activeFrom: midnight,
        activeTo: "2026-06-10T14:00:00.000Z",
      });

      assert(broader && broader.length === 3);
      const selected = { ...period, project, model, agent: "codex" } as const;

      const filtered = yield* reader.client("InsightOverview", {
        ...period,
        project,
        agent: "codex",
      });

      const countsForProject = broader.filter(
        (row) => row.project === project && row.tool === "codex",
      );

      assert.equal(
        filtered.current.sessions,
        countsForProject.reduce((sum, row) => sum + row.sessions, 0),
      );

      const priced = yield* reader.client("Usage", {
        ...period,
        project,
        agent: "codex",
        by: "model",
      });

      assert.equal(filtered.current.tokens, totalTokens(priced.total));
      assert.equal(filtered.current.cost, priced.total.cost);
      const usage = yield* reader.client("Usage", { ...selected, by: "day" });
      const overview = yield* reader.client("InsightOverview", selected);
      assert(totalTokens(usage.total) > 0);
      assert.equal(overview.current.tokens, totalTokens(usage.total));
      assert.equal(overview.current.cost, usage.total.cost);
      assert.equal(overview.current.unpriced, usage.total.unpriced);
      assert.equal(overview.days[0]?.cost, usage.total.cost);
      assert.equal(overview.current.sessions, 1);
      assert.equal(overview.previous.worked, 0);
      const none = yield* reader.client("InsightOverview", { ...selected, model: "absent" });
      assert.match(none.current, { sessions: 0, threads: 0, worked: 0, tokens: 0, cost: null });
    }),
  ),
);

test(
  "the overview offers usage models for the selected dates and visible projects even without turns",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, usageCounter, limitReader, project, otherProject } =
        yield* sessionLibrary;

      const usage = (name: string, at = finished) => ({
        at,
        events: [{ kind: "usage", at, model: name, request: null, last: counts, total: counts }],
      });

      yield* record([
        usage("usage-only"),
        usage("another"),
        usage("previous", started),
        { ...usage("other-project"), project: otherProject },
        { ...usage("other-provider"), tool: "claude-code" },
      ]);
      yield* usageCounter.countStale;
      yield* limitReader([project]);

      const selected = { ...period, agent: "codex", model: "another" } as const;
      const report = yield* reader.client("InsightOverview", selected);

      assert.deepEqual(new Set(report.modelChoices), new Set(["another", "usage-only"]));
      assert.equal(report.current.sessions, 1);
    }),
  ),
);

test(
  "an inaccessible copy cannot hide work or supply evidence of a T3 thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, limitReader, project, otherProject, sql, account } =
        yield* sessionLibrary;

      const [visible, hidden] = yield* record([
        { ...session, at: midnight, events: session.events.slice(1) },
        { ...session, project: otherProject },
      ]);

      yield* sql`update history_sessions set copy_of=${hidden} where session=${visible}`;
      yield* sql`insert into history_threads(owner,session,thread,current)
        values (${account},${hidden},'t3-code:other',true)`;
      yield* limitReader([project]);
      const report = yield* reader.client("InsightOverview", period);
      assert.match(report.current, { sessions: 1, threads: 0, worked: 120000 });
      assert.equal(report.previous.sessions, 0);
      yield* sql`insert into history_threads(owner,session,thread,current)
        values (${account},${visible},'t3-code:visible',true)`;
      const own = yield* reader.client("InsightOverview", period);
      assert.equal(own.current.threads, 1);
      yield* sql`update history_threads set inferred=true where session=${visible}`;
      const inferred = yield* reader.client("InsightOverview", period);
      assert.equal(inferred.current.threads, 0);
      const forbidden = reader.client("InsightOverview", { ...period, project: otherProject });
      assert.equal((yield* Effect.flip(forbidden))._tag, "Denied");
    }),
  ),
);

test(
  "a new event after midnight only contributes work once the hub has described it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, sql, describer } = yield* sessionLibrary;

      const [id] = yield* record([
        {
          at: started,
          events: [
            { kind: "user", body: "Check the orchard", at: started },
            { kind: "assistant", body: "Checking", at: "2026-06-09T14:01:00.000Z" },
            { kind: "assistant", body: "Done", at: finished },
          ],
        },
      ]);

      yield* sql`update history_sessions set counted_chain=chain, calls_prepared_from=chain || '/' || activity_events::text || '/' || activity_chain,
       read_events=3,worked=120000 where session=${id}`;
      const pending = yield* reader.client("InsightOverview", period);
      assert.equal(pending.current.worked, 60000);
      assert.equal(pending.uncounted, 1);
      yield* describer.describeUnread;
      const settled = yield* reader.client("InsightOverview", period);
      assert.equal(settled.current.worked, 120000);
      assert.equal(settled.uncounted, 0);
      yield* sql`update history_sessions set started_at=${midnight},read_events=0 where session=${id}`;
      const rebuilding = yield* reader.client("InsightOverview", period);
      assert.equal(rebuilding.uncounted, 1);
      assert.equal(rebuilding.current.worked, 0);
    }),
  ),
);
