import { randomUUID } from "node:crypto";

import { Array, Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { historyPageSize, SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import {
  sentFromThread,
  wrappedForDeepSeek,
  wrappedForGrok,
  wrappedRequest,
} from "./apps/testT3Prompts.ts";
import { readSessionCounts, readSessions } from "./listSessions.ts";
import { findMatches, searchHistory } from "./readHistory.ts";
import { sessionLibrary, workshop } from "./testSessions.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type {
  HistoryRead,
  SearchResults,
  SessionList,
  Speaker,
} from "@fleetfrog/protocol/domain/history";

const say = (body: string) => ({ kind: "assistant", body }) as const;

const greenhouse = randomUUID();

const datedLibrary = Effect.gen(function* () {
  const hub = yield* sessionLibrary;
  const { otherProject, record } = hub;

  const ids = yield* record([
    { at: "2026-09-01T00:00:00Z", events: [say("Drain the pond")] },
    { at: "2026-09-02T00:00:00Z", machine: greenhouse, tool: "claude-code" },
    { at: "2026-09-02T23:59:59.999Z", project: otherProject, events: [say("drain it")] },
    { at: "2026-09-03T00:00:00Z", project: otherProject },
    { at: null, events: [say("Drain twice")] },
  ]);

  return { ...hub, ids };
});

for (const [name, expected, filter] of [
  ["every session", [3, 2, 1, 0, 4], () => ({})],
  ["one project", [1, 0, 4], (project: string) => ({ projects: [project] })],
  ["two projects", [3, 2, 1, 0, 4], (a: string, b: string) => ({ projects: [a, b] })],
  ["one machine", [1], () => ({ machines: [greenhouse] })],
  ["one agent", [3, 2, 0, 4], () => ({ tools: ["codex"] })],
  [
    "a range that includes its start and excludes its end",
    [2, 1],
    () => ({ from: "2026-09-02T00:00:00.000Z", to: "2026-09-03T00:00:00.000Z" }),
  ],
  ["an open range without undated sessions", [2, 1, 0], () => ({ to: "2026-09-03T00:00:00.000Z" })],
  [
    "every filter with text",
    [2],
    (_: string, project: string) => ({
      projects: [project],
      machines: [workshop],
      tools: ["codex"],
      from: "2026-09-02T00:00:00.000Z",
      text: "DRAIN",
    }),
  ],
] as const) {
  test(
    `the session list narrows to ${name}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { rpc, owner, project, otherProject, ids } = yield* datedLibrary;
        const input = { _tag: "Sessions", ...filter(project, otherProject) };
        const { value } = yield* rpc(owner, input);

        assert.match(value, {
          sessions: expected.map((index) => ({ session: ids[index] })),
          before: null,
        });
      }),
    ),
  );
}

test(
  "session counts split by project, machine and agent within the dates and text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, otherProject } = yield* datedLibrary;

      const byProject = (row: { project: string | null; machine: string }) =>
        (row.project === project ? "own " : "other ") +
        (row.machine === greenhouse ? "greenhouse" : "workshop");

      const totals = (rows: Effect.Success<ReturnType<typeof read>>) =>
        rows && Object.fromEntries(rows.map((row) => [byProject(row), [row.tool, row.sessions]]));

      const read = (input: Parameters<typeof reader.client<"SessionCounts">>[1]) =>
        reader.client("SessionCounts", input);

      assert(project !== otherProject);
      assert.deepEqual(totals(yield* read({})), {
        "own workshop": ["codex", 2],
        "own greenhouse": ["claude-code", 1],
        "other workshop": ["codex", 2],
      });
      assert.deepEqual(totals(yield* read({ from: "2026-09-02T00:00:00.000Z" })), {
        "own greenhouse": ["claude-code", 1],
        "other workshop": ["codex", 2],
      });
      assert.deepEqual(totals(yield* read({ text: "drain" })), {
        "own workshop": ["codex", 2],
        "other workshop": ["codex", 1],
      });
      assert.deepEqual(yield* read({ text: "no such phrase" }), []);
    }),
  ),
);

test(
  "session counts date the first session's start and the latest activity in any of them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, record } = yield* sessionLibrary;
      const later = { ...say("Still pumping"), at: "2026-09-09T00:00:00Z" };

      yield* record([
        { at: "2026-09-02T00:00:00Z" },
        { at: "2026-09-01T00:00:00Z", events: [later] },
        { at: "2026-09-05T00:00:00Z" },
      ]);

      assert.match(yield* reader.client("SessionCounts", {}), [
        {
          project,
          sessions: 3,
          startedAt: "2026-09-01T00:00:00.000Z",
          activeAt: "2026-09-09T00:00:00.000Z",
        },
      ]);
    }),
  ),
);

test(
  "a project's recent sessions are the five that were active last, however many started since",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, otherProject, record, limitReader } = yield* sessionLibrary;
      const later = { ...say("Still pumping"), at: "2026-09-09T00:00:00Z" };

      const [resumed, ...started] = yield* record([
        { at: "2026-09-01T00:00:00Z", events: [later] },
        ...Array.makeBy(60, (minute) => ({
          at: new Date(Date.UTC(2026, 8, 2, 0, minute)).toISOString(),
        })),
      ]);

      yield* record([
        { at: "2026-09-10T00:00:00Z", parent: resumed },
        { at: "2026-09-10T00:00:00Z", project: otherProject },
      ]);

      const read = reader.client("RecentSessions", { project });

      assert.deepEqual(
        (yield* read).map(({ session }) => session),
        [resumed, ...started.slice(-4).toReversed()],
      );

      yield* limitReader([otherProject]);
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
    }),
  ),
);

test(
  "sessions listed by last activity put a long conversation above a newer one, in every page",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const on = (day: number) => `2026-09-${String(day).padStart(2, "0")}T09:00:00Z`;
      const pumping = (day: number) => [{ ...say("Pump"), at: on(day) }];

      const [long, middle, undated, newest] = yield* record([
        { at: on(1), events: pumping(24) },
        { at: on(21), events: pumping(22) },
        { at: null, events: [say("Pump")] },
        { at: on(23) },
      ]);

      const read = Effect.fnUntraced(function* (text?: string) {
        const listed = { ...(text && { text }), order: "active", limit: 1 } as const;
        const sessions: string[] = [];
        let page = yield* reader.client("Sessions", listed);

        for (;;) {
          sessions.push(...page.sessions.map(({ session }) => session));

          if (page.before === null) {
            return sessions;
          }

          page = yield* reader.client("Sessions", { ...listed, before: page.before });
        }
      });

      assert.deepEqual<unknown>(yield* read(), [long, newest, middle, undated]);
      assert.deepEqual<unknown>(yield* read("pump"), [long, middle, undated]);
    }),
  ),
);

test(
  "sessions are listed on every day between their start and last activity, and their counts agree",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [long, short] = yield* record([
        {
          at: "2026-09-21T09:00:00Z",
          events: [{ ...say("Still pumping"), at: "2026-09-24T09:00:00Z" }],
        },
        { at: "2026-09-22T00:00:00Z" },
        { at: null },
      ]);

      for (const [day, expected] of [
        [20, []],
        [21, [long]],
        [22, [long, short]],
        [24, [long]],
        [25, []],
      ] as const) {
        const dates = {
          activeFrom: `2026-09-${day}T00:00:00.000Z`,
          activeTo: `2026-09-${day + 1}T00:00:00.000Z`,
        };

        const { sessions } = yield* reader.client("Sessions", { ...dates, order: "active" });
        const counts = yield* reader.client("SessionCounts", dates);

        assert.deepEqual<unknown>(
          sessions.map(({ session }) => session),
          expected,
          `on day ${day}`,
        );
        assert.deepEqual(
          counts?.map((row) => row.sessions),
          expected.length === 0 ? [] : [expected.length],
          `counted on day ${day}`,
        );
      }
    }),
  ),
);

const allPages = Effect.fnUntraced(function* (client: Client, text?: string) {
  const pages: Array<typeof SessionList.Type> = [];
  let before: string | null = null;

  do {
    const page: typeof SessionList.Type = yield* client("Sessions", {
      ...(text && { text }),
      ...(before && { before }),
    });

    pages.push(page);
    before = page.before;
  } while (before);

  return pages.map(({ sessions }) => sessions.map(({ session }) => session));
});

for (const [name, text, repeats] of [
  ["without text", undefined, 1],
  ["for a rare phrase", "Valve", 1],
  ["for a phrase in thousands of events", "valve", 30],
] as const) {
  test(
    `paging ${name} lists sessions that started together once each`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { reader, record } = yield* sessionLibrary;

        const ids = yield* record(
          Array.makeBy(120, () => ({
            at: "2026-09-02T00:00:00Z",
            events: Array.makeBy(repeats, () => say("Open the valve")),
          })),
        );

        const pages = yield* allPages(reader.client, text);

        assert.deepEqual(
          pages.map((page) => page.length),
          [50, 50, 20],
        );
        assert.deepEqual(pages.flat().toSorted(), [...ids].toSorted());

        assert.match(yield* reader.client("SessionCounts", { ...(text && { text }) }), [
          { sessions: 120 },
        ]);
      }),
    ),
  );
}

const repeatedLongAgo = Effect.gen(function* () {
  const hub = yield* sessionLibrary;
  const { record, otherProject } = hub;

  yield* record(Array.makeBy(1001, () => ({ at: "2026-09-05T00:00:00Z", events: [say("Prune")] })));

  const [repeated, rare] = yield* record([
    {
      at: "2026-09-02T00:00:00Z",
      project: otherProject,
      events: Array.makeBy(5000, () => say("Check valve")),
    },
    { at: "2026-09-01T00:00:00Z", events: [say("Prune"), say("Valve closed")] },
  ]);

  assert(rare);

  return { ...hub, repeated, rare };
});

test(
  "a phrase repeated thousands of times in old sessions is found but not counted",
  testEffect(() =>
    Effect.gen(function* () {
      const { reader, repeated, rare } = yield* repeatedLongAgo;

      assert.match(yield* reader.client("Sessions", { text: "valve" }), {
        sessions: [
          { session: repeated, match: { ordinal: 1, offset: 6 } },
          { session: rare, match: { ordinal: 2, offset: 0 } },
        ],
        before: null,
      });
      assert.equal(yield* reader.client("SessionCounts", { text: "valve" }), null);
    }),
  ),
);

test(
  "a search finds every match, newest first, whatever the size of the sessions it reads",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, database } = yield* sessionLibrary;
      const start = Date.parse("2026-09-30T00:00:00Z");

      const recorded = yield* record(
        Array.makeBy(150, (hours) => ({
          at: new Date(start - hours * 3_600_000).toISOString(),
          events: [say(hours % 5 === 1 ? "Prune" : "Valve")],
        })),
      );

      const eventsHeld = recorded.map((_, index) => [2, 60_000, 24_000, 700, 49_999, 1][index % 6]);

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions s set events=held.events,target=held.events
          from unnest(${recorded}::uuid[],${eventsHeld}::integer[]) held(session,events)
          where s.session=held.session`,
      ).pipe(Effect.provide(database));

      const expected = recorded.filter((_, index) => index % 5 !== 1);
      const listed = yield* allPages(reader.client, "valve");
      const searched: string[] = [];
      let hitsBefore: string | null | undefined;

      do {
        const page = yield* reader.client("Search", {
          text: "valve",
          limit: 40,
          ...(hitsBefore && { before: hitsBefore }),
        });

        searched.push(...page.hits.map(({ session }) => session));
        hitsBefore = page.before;
      } while (hitsBefore);

      assert.deepEqual(listed.flat(), expected);
      assert.deepEqual(searched, expected);
    }),
  ),
);

const secondsEachRead = (seconds: number) =>
  Effect.clockWith((clock) => {
    let now = 0n;
    const tick = () => (now += BigInt(seconds) * 1_000_000_000n);

    return Effect.succeed<Clock.Clock>({
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
      currentTimeMillis: clock.currentTimeMillis,
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe: tick,
      monotonicTimeNanos: Effect.sync(tick),
      sleep: (duration) => clock.sleep(duration),
    });
  });

test(
  "a slow search stops early, says how far back it got and finds the rest from there",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        record,
        database,
        account,
        reader: { client },
      } = yield* sessionLibrary;

      const quiet = Array.makeBy(320, () => ({
        at: "2026-09-05T00:00:00Z",
        events: [say("Prune")],
      }));

      const [newest] = yield* record([{ at: "2026-09-09T00:00:00Z", events: [say("Valve pump")] }]);
      yield* record(quiet);
      const [oldest] = yield* record([{ at: "2026-09-01T00:00:00Z", events: [say("Valve")] }]);
      const reader = { owner: account, projects: "all" } as const;
      const text = "valve";

      const slowly = <A, E>(read: Effect.Effect<A, E, SqlClient.SqlClient>) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const clock = yield* secondsEachRead(3);

          return yield* sql.withTransaction(read).pipe(Effect.provideService(Clock.Clock, clock));
        }).pipe(Effect.provide(database));

      const searches = [
        (before?: string) =>
          readSessions(reader, { text, ...(before && { before }) }).pipe(
            Effect.map(({ sessions, ...page }) => ({
              ...page,
              found: sessions.map(({ session }) => session),
            })),
          ),
        (before?: string) =>
          searchHistory(reader, { text, ...(before && { before }) }).pipe(
            Effect.map(({ hits, ...page }) => ({
              ...page,
              found: hits.map(({ session }) => session),
            })),
          ),
      ];

      for (const search of searches) {
        const first = yield* slowly(search());

        assert.match(first, {
          found: [newest],
          searchedTo: "2026-09-05T00:00:00.000Z",
        });

        const second = yield* slowly(search(first.before ?? undefined));
        assert.match(second, { found: [], searchedTo: "2026-09-05T00:00:00.000Z" });

        const last = yield* slowly(search(second.before ?? undefined));
        assert.deepEqual(last, { found: [oldest], before: null });
      }

      assert.equal(yield* slowly(readSessionCounts(reader, { text })), null);

      const reordered = { text: "pump valve" };
      const paused = yield* slowly(searchHistory(reader, reordered));
      assert(paused.before);
      assert.deepEqual(paused.hits, []);
      const resumed = yield* client("Search", { ...reordered, before: paused.before });
      assert.match(resumed.hits, [{ session: newest }]);
    }),
  ),
);

test(
  "a search cut short by its time limit keeps what it covered and says how far back it got",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, database, account } = yield* sessionLibrary;

      const quiet = Array.makeBy(100, () => ({
        at: "2026-09-05T00:00:00Z",
        events: [say("Prune")],
      }));

      const text = "valve";
      yield* record(quiet);
      yield* record([{ at: "2026-09-01T00:00:00Z", events: [say(text)] }]);
      const reader = { owner: account, projects: "all" } as const;

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`create function cancel_at_limit() returns boolean language plpgsql as $$
        begin
          if current_setting('statement_timeout') = current_setting('test.cancel_at') then
            raise query_canceled;
          end if;
          return true;
        end $$`;

      const search = Effect.fnUntraced(
        function* (seconds: number, cancelAt: string) {
          const clock = yield* secondsEachRead(seconds);
          yield* sql`select set_config('test.cancel_at',${cancelAt},true)`;
          yield* sql`create temp view history_events as
            select * from hub.history_events where cancel_at_limit()`;

          const page = yield* readSessions(reader, { text }).pipe(
            Effect.provideService(Clock.Clock, clock),
          );

          yield* sql`drop view pg_temp.history_events`;

          return page;
        },
        sql.withTransaction,
        Effect.provide(database),
      );

      assert.match(yield* search(4, "1s"), {
        sessions: [],
        searchedTo: "2026-09-05T00:00:00.000Z",
      });

      const [match] = yield* record([{ at: "2026-09-04T00:00:00Z", events: [say(text)] }]);
      yield* record(
        Array.makeBy(810, () => ({ at: "2026-09-03T00:00:00Z", events: [say("Prune")] })),
      );

      assert.match(yield* search(2, "400ms"), {
        sessions: [{ session: match }],
        searchedTo: "2026-09-03T00:00:00.000Z",
      });
    }),
  ),
);

test(
  "a search reads neither the other texts in the sessions it covers nor the phrase's matches elsewhere",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, database, account, project, otherProject } = yield* sessionLibrary;
      const draining = "The pond is draining. ".repeat(60);

      const repeated = (body: string, place: string) =>
        Array.makeBy(200, () => ({
          project: place,
          at: "2026-09-02T00:00:00Z",
          events: Array.replicate(say(body), 20),
        }));

      yield* record(repeated(`Valve closed. ${draining}`, otherProject));
      yield* record(repeated(draining, project));
      const [here] = yield* record([{ at: "2026-09-01T00:00:00Z", events: [say("Valve C++")] }]);
      assert(here);
      const reader = { owner: account, projects: "all" } as const;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`select gin_clean_pending_list('history_search')`;
        yield* sql`analyze history_events`;

        const eventsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
          from pg_stat_xact_user_tables where relid='history_events'::regclass`.pipe(
          Effect.map(([events]) => Number(events?.read)),
        );

        const readingFew = Effect.fnUntraced(function* <A, E, R>(search: Effect.Effect<A, E, R>) {
          yield* sql`set local max_parallel_workers=0`;
          const before = yield* eventsRead;
          const found = yield* search;
          const read = (yield* eventsRead) - before;
          assert(read > 0 && read < 20, `${read} events were read`);

          return found;
        }, sql.withTransaction);

        const list = yield* readingFew(
          readSessions(reader, { text: "valve", projects: [project] }),
        );

        assert.match(list.sessions, [{ session: here }]);

        const matches = yield* readingFew(findMatches(reader, { session: here, text: "c++" }));
        assert.deepEqual(matches, [{ ordinal: 1, offset: 6 }]);
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a limited reader sees no session, count or snippet from another project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* repeatedLongAgo;
      const { reader, database, record, repeated, rare, project, otherProject } = hub;

      const { client } = reader;
      yield* hub.limitReader([project]);

      assert.match(yield* client("Sessions", { text: "valve" }), {
        sessions: [{ session: rare, match: { snippet: "Valve closed" } }],
        before: null,
      });
      assert.match(yield* client("SessionCounts", { text: "valve" }), [{ project, sessions: 1 }]);
      assert.match(yield* client("SessionCounts", {}), [{ project, sessions: 1002 }]);
      assert.equal(
        (yield* Effect.flip(client("Sessions", { projects: [project, otherProject] })))._tag,
        "Denied",
      );

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set title='Mend the sluice',read_events=events where ${sql.in("session", [repeated, rare])}`,
      ).pipe(Effect.provide(database));

      const titled = yield* client("Sessions", { text: "sluice" });
      assert.deepEqual(
        titled.sessions.map(({ session, match }) => [session, match]),
        [[rare, undefined]],
      );

      const [, previous] = yield* record([
        { at: "2026-09-08T00:00:00Z", events: [say("Valve"), say("Valve")] },
        { at: "2026-09-07T00:00:00Z", events: [say("Valve")] },
      ]);

      assert.match(
        yield* client("Search", {
          text: "valve",
          limit: 1,
          before: `2026-09-07T00:00:00.000Z/${previous}/1`,
        }),
        { hits: [{ session: rare, ordinal: 2 }], before: null },
      );

      const denials = yield* Effect.all([
        Effect.flip(client("Search", { text: "valve", session: repeated })),
        Effect.flip(client("Outline", { session: repeated })),
        Effect.flip(client("Conversation", { session: repeated, from: 0 })),
        Effect.flip(client("Event", { session: repeated, ordinal: 1, offset: 0 })),
      ]);

      assert.deepEqual(
        denials.map(({ _tag }) => _tag),
        ["Denied", "Denied", "Denied", "Denied"],
      );
    }),
  ),
);

test(
  "a phrase only in a session's title finds that session, without a place in its text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, reader, database, record, project, otherProject, limitReader } =
        yield* sessionLibrary;

      const [titled, said, hidden] = yield* record([
        { at: "2026-09-03T00:00:00Z", events: [say("Closed the valve")] },
        { at: "2026-09-02T00:00:00Z", events: [say("Drain the pond")] },
        { at: "2026-09-01T00:00:00Z", project: otherProject, events: [say("Oiled the hinge")] },
      ]);

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set title='Drain the pond',read_events=events where session<>${said}`,
      ).pipe(Effect.provide(database));

      const { value: found } = yield* rpc(owner, { _tag: "Sessions", text: "DRAIN" });

      assert.match(found, {
        sessions: [
          { session: titled },
          { session: said, match: { ordinal: 1, offset: 0 } },
          { session: hidden },
        ],
      });

      const counts = yield* reader.client("SessionCounts", { text: "drain" });
      assert.deepEqual(
        new Map(counts?.map((count) => [count.project, count.sessions])),
        new Map([
          [project, 2],
          [otherProject, 1],
        ]),
      );

      const { value: byAgent } = yield* rpc(owner, {
        _tag: "Sessions",
        text: "drain",
        saidBy: "agent",
      });

      assert.match(byAgent, { sessions: [{ session: said }] });

      yield* limitReader([otherProject]);
      const { sessions } = yield* reader.client("Sessions", { text: "drain" });
      const [only, ...others] = sessions;
      assert.equal(only?.session, hidden);
      assert.equal(only?.match, undefined);
      assert.equal(others.length, 0);
    }),
  ),
);

test(
  "text search covers messages and tools but not working folders",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [session] = yield* record([
        { events: [{ kind: "context", body: "/pond" }, say("The pond is full")] },
        { events: [say("Nothing to report")] },
      ]);

      const text = "pond";
      const { sessions } = yield* reader.client("Sessions", { text });
      assert.match(sessions, [{ session, match: { ordinal: 2 } }]);

      for (const search of [{ text }, { text, session }]) {
        const { hits } = yield* reader.client("Search", search);
        assert.match(hits, [{ session, ordinal: 2 }]);
      }
    }),
  ),
);

test(
  "text search ignores case, treats wildcards literally and counts characters to the match",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [session] = yield* record([
        {
          events: [
            say("Saved 50 percent done\\x"),
            say("İ🌏 Saved 50%_DONE\\X today"),
            say("50%_done\\x again"),
          ],
        },
        { events: [say("Saved 50%-done/x")] },
      ]);

      const text = "50%_Done\\x";
      const found = { ordinal: 2, kind: "assistant", offset: 9 };
      const snippet = "İ🌏 Saved 50%_DONE\\X today";
      assert.match(yield* reader.client("Sessions", { text }), {
        sessions: [{ session, match: { ...found, snippet } }],
        before: null,
      });
      assert.match((yield* reader.client("Search", { text })).hits, [
        { session, ...found, snippet },
        { session, ordinal: 3, offset: 0 },
      ]);
    }),
  ),
);

test(
  "sessions without a project are listed and counted, but not for a limited reader",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, limitReader } = yield* sessionLibrary;
      const { client } = reader;
      const [own, stray] = yield* record([{}, { project: null, events: [say("valve")] }]);
      assert(own && stray);

      const listed = (projects: Array.NonEmptyReadonlyArray<string | null>) =>
        client("Sessions", { projects }).pipe(
          Effect.map(({ sessions }) => sessions.map(({ session }) => session).toSorted()),
        );

      assert.deepEqual(yield* listed([null]), [stray]);
      assert.deepEqual(yield* listed([null, project]), [own, stray].toSorted());
      assert.match(yield* client("SessionCounts", { text: "valve" }), [
        { project: null, sessions: 1 },
      ]);

      yield* limitReader([project]);
      assert.equal((yield* Effect.flip(listed([project, null])))._tag, "Denied");
      assert.match((yield* client("Sessions", {})).sessions, [{ session: own }]);
      assert.deepEqual(yield* client("SessionCounts", { text: "valve" }), []);
    }),
  ),
);

test(
  "the top level leaves out sessions whose starter is listed, and the counts keep them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const { client } = reader;
      const [parent] = yield* record([{ at: "2026-09-01T00:00:00Z", project: otherProject }]);

      const [child, orphan] = yield* record([
        { at: "2026-09-02T00:00:00Z", parent },
        { at: "2026-09-03T00:00:00Z", parent: SessionId.make(randomUUID()) },
      ]);

      assert(child && orphan);

      const read = (filter: Partial<HistoryRead["Sessions"]> = {}) =>
        Effect.all([client("Sessions", filter), client("SessionCounts", {})]).pipe(
          Effect.map(([{ sessions }, counts]) => [
            sessions.map(({ session }) => session),
            counts?.reduce((total, row) => total + row.sessions, 0),
          ]),
        );

      const topLevel = { startedBy: null };
      assert.deepEqual(yield* read(), [[orphan, child, parent], 3]);
      assert.deepEqual(yield* read(topLevel), [[orphan, parent], 3]);
      assert.deepEqual(yield* read({ ...topLevel, projects: [project] }), [[orphan, child], 3]);
      yield* limitReader([project]);
      assert.deepEqual(yield* read(topLevel), [[orphan, child], 2]);
    }),
  ),
);

for (const [name, repeats] of [
  ["a rare phrase", 1],
  ["a phrase in thousands of events", 50],
] as const) {
  test(
    `searching for ${name} pages from the newest session, in event order`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { reader, record } = yield* sessionLibrary;
        const events = Array.makeBy(30 * repeats, () => say("Open the valve"));

        const ids = yield* record([
          { at: null, events },
          { at: "2026-09-01T00:00:00Z", events },
          { at: "2026-09-03T00:00:00Z", events },
          { at: "2026-09-02T00:00:00Z", events },
        ]);

        const found: Array<readonly [string, number]> = [];
        let before: string | null = null;

        do {
          const page: typeof SearchResults.Type = yield* reader.client("Search", {
            text: "VALVE",
            ...(before && { before }),
          });

          found.push(...page.hits.map(({ session, ordinal }) => [session, ordinal] as const));
          before = page.before;
        } while (before && found.length < 200);

        const expected = [ids[2], ids[3], ids[1], ids[0]].flatMap((id) =>
          events.map((_, index) => [id, index + 1] as const),
        );

        assert.greaterThanOrEqual(found.length, 120);
        assert.deepEqual<unknown>(found, expected.slice(0, found.length));
      }),
    ),
  );
}

test(
  "a snippet keeps 80 characters either side of the match",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      yield* record([{ events: [say("a".repeat(200) + "VALVE" + "b".repeat(200))] }]);

      const { sessions } = yield* reader.client("Sessions", { text: "valve" });

      assert.match(sessions, [
        { match: { offset: 200, snippet: "a".repeat(80) + "VALVE" + "b".repeat(80) } },
      ]);
    }),
  ),
);

test(
  "search inside one session reads its matches from the start, a page at a time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [session] = yield* record([
        { events: Array.makeBy(60, () => say("Open the valve")) },
        { events: [say("valve two")] },
      ]);

      const search = { text: "Valve", session };
      const first = yield* reader.client("Search", search);
      assert(first.before);
      const rest = yield* reader.client("Search", { ...search, before: first.before });

      assert.deepEqual(
        [first, rest].map(({ hits }) => hits.map(({ ordinal }) => ordinal)),
        [Array.range(1, 50), Array.range(51, 60)],
      );
      assert.equal(rest.before, null);
    }),
  ),
);

test(
  "a search between two days finds what was said then, whenever the session started",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const valveAt = (at: string | null) => ({ ...say("Open the valve"), at });

      const [long, , timeless] = yield* record([
        {
          at: "2026-09-01T00:00:00Z",
          events: [
            valveAt("2026-09-01T23:59:59.999Z"),
            valveAt("2026-09-02T00:00:00.000Z"),
            valveAt("2026-09-02T23:59:59.999Z"),
            valveAt("2026-09-03T00:00:00.000Z"),
          ],
        },
        { at: "2026-09-04T00:00:00Z", events: [valveAt(null)] },
        { at: "2026-09-02T08:00:00Z", events: [valveAt(null)] },
        { at: null, events: [valveAt(null)] },
      ]);

      const day = { from: "2026-09-02T00:00:00.000Z", to: "2026-09-03T00:00:00.000Z" };

      const found = (search: Partial<HistoryRead["Search"]>) =>
        reader
          .client("Search", { text: "valve", ...day, ...search })
          .pipe(Effect.map(({ hits }) => hits.map(({ session, ordinal }) => [session, ordinal])));

      assert.deepEqual<unknown>(yield* found({}), [
        [timeless, 1],
        [long, 2],
        [long, 3],
      ]);
      assert.deepEqual<unknown>(yield* found({ session: long, order: "newest" }), [
        [long, 3],
        [long, 2],
      ]);
    }),
  ),
);

test(
  "search inside one session can start from the newest match",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const at = "2026-06-03T10:00:00.000Z";

      const [session] = yield* record([
        { events: [...Array.makeBy(4, () => say("Open the valve")), { ...say("Valve"), at }] },
      ]);

      const search = { text: "valve", session, order: "newest", limit: 3 } as const;
      const first = yield* reader.client("Search", search);
      assert(first.before);
      const rest = yield* reader.client("Search", { ...search, before: first.before });

      assert.match(first.hits, [{ ordinal: 5, at }, { ordinal: 4, at: null }, { ordinal: 3 }]);
      assert.match(rest, { hits: [{ ordinal: 2 }, { ordinal: 1 }], before: null });
    }),
  ),
);

const spoken = [
  { kind: "user", body: "Open the valve" },
  { kind: "assistant", body: "The valve is open" },
  { kind: "call", call: "one", name: "Bash", body: "open valve" },
  { kind: "result", call: "one", body: "valve: open" },
  { kind: "user", body: "<system-reminder>valve</system-reminder>" },
  {
    kind: "user",
    body: '[T3 Code: the agent in T3 thread "pond" sent this message, not the user.]\n\nShut the valve',
  },
  { kind: "user", body: "Act as the review sub-agent for this task.\n\nCheck the valve" },
  {
    kind: "user",
    body: '[T3 Code: scheduled task "Weekly" sent this prompt, not the user typing in this chat.]\n\nTest the valve',
  },
  { kind: "user", body: "Is the valve shut?" },
  { kind: "user", body: "<system-reminder>valve</system-reminder>\n\nPaint it" },
  {
    kind: "user",
    body: '<system-reminder>Paint</system-reminder>\n[T3 Code: the agent in T3 thread "pond" sent this message, not the user.]\n\nOil the valve',
  },
  {
    kind: "user",
    body: "# Context from my IDE setup:\n\n## Open tabs:\n- valve.ts\n\n## My request for Codex:\nWash the boat",
  },
  {
    kind: "user",
    body: '<system-reminder>valve</system-reminder>\n[T3 Code: the agent in T3 thread "pond" sent this message, not the user.]\n\nPaint the hatch',
  },
  ...[
    'Delegated task "Check the pump" [completed] in child thread thread:pond (…pump):\nThe valve holds.',
    "Update on pull request #7 (https://github.com/pond/farm/pull/7), which T3 Code is watching for you:\n\nCheck passed: valve",
    "Pull request #7 (https://github.com/pond/farm/pull/7) was merged into main. The valve is in.",
    "The thread you launched, [Fix the valve](t3-thread://v2/pond), ended: completed.",
    "The thread you launched, [Fix the valve](t3-thread://v2/pond), needs these notes.",
  ].map((body) => ({ kind: "user", body })),
];

test(
  "a search can be limited to what the person, the agent or a tool wrote",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;

      const [session] = yield* record([{ at: "2026-06-03T10:00:00.000Z", events: spoken }]);

      const [helped] = yield* record([
        {
          at: "2026-06-04T10:00:00.000Z",
          parent: session,
          events: [{ kind: "user", body: "Paint the valve" }, say("Valve painted")],
        },
      ]);

      const ordinals = Effect.fnUntraced(function* (search: Partial<HistoryRead["Search"]>) {
        const { hits } = yield* client("Search", { text: "valve", ...search });

        return hits.map((hit) => (hit.session === helped ? "helper" : hit.ordinal));
      });

      assert.deepEqual(yield* ordinals({ saidBy: "person" }), [1, 8, 9, 18]);
      assert.deepEqual(
        yield* ordinals({ saidBy: "person", session, order: "newest" }),
        [18, 9, 8, 1],
      );
      assert.deepEqual(yield* ordinals({ saidBy: "agent" }), [
        "helper",
        "helper",
        2,
        6,
        7,
        11,
        14,
        15,
        16,
        17,
      ]);
      assert.deepEqual(yield* ordinals({ saidBy: "tool" }), [3, 4]);

      const sessions = Effect.fnUntraced(function* (saidBy: Speaker) {
        const found = yield* client("Sessions", { text: "valve", saidBy });

        return found.sessions.map((item) => [item.session, item.match?.ordinal]);
      });

      assert.deepEqual(yield* sessions("person"), [[session, 1]]);
      assert.deepEqual(yield* sessions("agent"), [
        [helped, 1],
        [session, 2],
      ]);
      assert.deepEqual(yield* sessions("tool"), [[session, 3]]);
    }),
  ),
);

test(
  "what someone wrote is found among thousands of matches in what others wrote",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const noise = Array.makeBy(1100, () => say("The valve is open"));

      const [wanted] = yield* record([
        { at: "2026-06-03T10:00:00.000Z", events: [...noise, spoken[0] ?? {}] },
        { at: "2026-06-04T10:00:00.000Z", events: noise },
      ]);

      const search = { text: "valve", saidBy: "person" } as const;

      assert.match((yield* reader.client("Search", search)).hits, [
        { session: wanted, ordinal: 1101 },
      ]);
      assert.match((yield* reader.client("Sessions", search)).sessions, [
        { session: wanted, match: { ordinal: 1101 } },
      ]);

      const [helped] = yield* record([
        {
          at: "2026-06-05T10:00:00.000Z",
          parent: wanted,
          events: [
            ...Array.makeBy(1100, (index) => ({
              kind: "call",
              call: `open-${index}`,
              name: "Bash",
              body: "open valve",
            })),
            { kind: "user", body: "Paint the valve" },
          ],
        },
      ]);

      const byAgent = { text: "valve", saidBy: "agent", limit: 1 } as const;

      assert.match((yield* reader.client("Search", byAgent)).hits, [
        { session: helped, ordinal: 1101 },
      ]);
      assert.match((yield* reader.client("Sessions", byAgent)).sessions, [
        { session: helped, match: { ordinal: 1101 } },
      ]);
    }),
  ),
);

test(
  "a match in what someone wrote starts in their own words, after the setup text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const setup = "\n<system-reminder>Mind the valve</system-reminder>\n\n";

      const [session] = yield* record([
        { events: [{ kind: "user", body: `${setup}Shut the valve` }] },
      ]);

      const match = { offset: `${setup}Shut the `.length, snippet: "Shut the valve" };
      const search = { text: "valve", saidBy: "person" } as const;

      assert.match((yield* reader.client("Search", search)).hits, [{ session, ...match }]);
      assert.match((yield* reader.client("Sessions", search)).sessions, [{ session, match }]);

      const note =
        '[T3 Code: the agent in T3 thread "pond" sent this message, not the user.]\n\nAct as the review sub-agent for this task.\n\n';

      const [asked] = yield* record([
        {
          events: [
            { kind: "user", body: `${note}Drain the pond` },
            {
              kind: "user",
              body: '[T3 Code: scheduled task "Weekly" sent this prompt, not the user typing in this chat.]\n\nSweep the deck',
            },
          ],
        },
      ]);

      const hits = Effect.fnUntraced(function* (text: string, speaker: Speaker) {
        return (yield* reader.client("Search", { text, saidBy: speaker })).hits;
      });

      assert.match(yield* hits("pond", "agent"), [
        { session: asked, offset: `${note}Drain the `.length, snippet: "Drain the pond" },
      ]);
      assert.match(yield* hits("deck", "person"), [{ session: asked, snippet: "Sweep the deck" }]);
      assert.deepEqual(yield* hits("review", "agent"), []);
      assert.deepEqual(yield* hits("weekly", "person"), []);

      const command =
        "<command-message>survey</command-message>\n<command-name>/survey</command-name>\n<command-args>the culvert</command-args>";

      const [surveyed] = yield* record([{ events: [{ kind: "user", body: command }] }]);

      assert.match(yield* hits("culvert", "person"), [
        { session: surveyed, offset: command.indexOf("culvert") },
      ]);
      assert.match(yield* hits("/survey", "person"), [{ session: surveyed }]);

      for (const tag of ["command-message", "command-name", "command-args"]) {
        assert.deepEqual(yield* hits(tag, "person"), []);
      }

      const example =
        "<user_request>Fix the shed</user_request>\n<response>Replace the shingle</response>";

      yield* record([{ events: [{ kind: "user", body: example }] }]);
      assert.match(yield* hits("shingle", "person"), [{ offset: example.indexOf("shingle") }]);

      for (const wrap of [wrappedForDeepSeek, wrappedForGrok, wrappedRequest]) {
        const typed = wrap("Mend the trellis");
        const task = "Explain </user_request> <runtime_info> and then prune the quince";
        const sent = wrap(sentFromThread("pond", task));

        const [wrapped] = yield* record([
          {
            events: [
              { kind: "user", body: typed },
              { kind: "user", body: sent },
            ],
          },
        ]);

        const found = (text: string, speaker: Speaker) =>
          hits(text, speaker).pipe(
            Effect.map((all) => all.filter(({ session: holder }) => holder === wrapped)),
          );

        assert.match(yield* found("trellis", "person"), [
          { ordinal: 1, offset: typed.indexOf("trellis"), snippet: "Mend the trellis" },
        ]);
        assert.match(yield* found("quince", "agent"), [
          { ordinal: 2, offset: sent.indexOf("quince"), snippet: task },
        ]);
        assert.deepEqual(yield* found("quince", "person"), []);

        for (const speaker of ["person", "agent"] as const) {
          assert.deepEqual(yield* found("hinge", speaker), []);
          assert.deepEqual(yield* found("greenhouse", speaker), []);
        }
      }
    }),
  ),
);

test(
  "every place a phrase appears in one session comes back in order, starting where the search says",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [session] = yield* record([
        {
          events: [
            say("Close the hatch"),
            ...Array.makeBy(60, (index) => say("x".repeat(index) + " VALVE")),
          ],
        },
        { events: [say("valve two")] },
      ]);

      const matches = yield* reader.client("SessionMatches", { text: "Valve", session });

      assert.deepEqual(
        matches,
        Array.makeBy(60, (index) => ({ ordinal: index + 2, offset: index + 1 })),
      );

      const [repeated] = yield* record([
        { events: [say("İzmir 🌏 VALVE, valve and Valve"), say("no match"), say("valvevalve")] },
      ]);

      const places = yield* reader.client("SessionMatches", { text: "valve", session: repeated });

      assert.deepEqual(places, [
        { ordinal: 1, offset: 8 },
        { ordinal: 1, offset: 15 },
        { ordinal: 1, offset: 25 },
        { ordinal: 3, offset: 0 },
        { ordinal: 3, offset: 5 },
      ]);

      const { hits } = yield* reader.client("Search", { text: "valve", session: repeated });

      assert.deepEqual(
        hits.map(({ ordinal, offset }) => ({ ordinal, offset })),
        places.filter(({ ordinal }, index) => places[index - 1]?.ordinal !== ordinal),
      );

      assert.deepEqual(yield* reader.client("SessionMatches", { text: "gasket", session }), []);
    }),
  ),
);

test(
  "sessions collected moments ago are listed promptly, before the database has counted them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, database, record } = yield* sessionLibrary;

      yield* SqlClient.SqlClient.use(
        (sql) => sql`alter table history_sessions set (autovacuum_enabled=false)`,
      ).pipe(Effect.provide(database));

      const [starter, started, ...others] = yield* record(
        Array.makeBy(120, () => ({ at: "2026-09-01T00:00:00Z" })),
      );

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set started_by=${starter} where session=${started}`,
      ).pipe(Effect.provide(database));

      const { value } = yield* rpc(owner, { _tag: "Sessions", startedBy: null }).pipe(
        Effect.timeout("5 seconds"),
      );

      assert.match(value, {
        sessions: [starter, ...others]
          .toSorted()
          .slice(0, historyPageSize)
          .map((session) => ({ session })),
      });
    }),
  ),
);

test(
  "a phrase outside the reader's projects doesn't hide separate words in a single message",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const text = "pump 50%";

      const [older, newer, exact] = yield* record([
        { at: "2026-09-01T00:00:00Z", events: [say("50% of the pump")] },
        { at: "2026-09-02T00:00:00Z", events: [say("🌱 50% PUMP")] },
        { project: otherProject, events: [say(text)] },
        { events: [say("50%"), say("pump"), say("500 pump")] },
      ]);

      assert(newer && exact);

      const filtered = yield* reader.client("Sessions", { text, projects: [project] });
      assert(filtered.words);
      assert.equal(filtered.sessions.length, 2);
      assert.match((yield* reader.client("Search", { text })).hits, [{ session: exact }]);
      assert.match((yield* reader.client("Sessions", { text })).sessions, [{ session: exact }]);
      yield* limitReader([project]);

      const first = yield* reader.client("Sessions", { text, limit: 1 });
      assert.match(first.sessions, [
        { session: newer, match: { offset: 6, word: "pump", snippet: "🌱 50% PUMP" } },
      ]);
      assert(first.before);
      const next = yield* reader.client("Sessions", { text, before: first.before });
      assert.match(next, { sessions: [{ session: older }], before: null });
      assert.match(yield* reader.client("SessionCounts", { text }), [{ project, sessions: 2 }]);

      const search = { text, saidBy: "agent", limit: 1 } as const;
      const page = yield* reader.client("Search", search);
      assert.match(page.hits, [{ session: newer, offset: 6, word: "pump" }]);
      assert(page.before);
      assert.match(yield* reader.client("Search", { ...search, before: page.before }), {
        hits: [{ session: older, offset: 11 }],
        before: null,
      });
      assert.match(yield* reader.client("Search", { text, session: older }), {
        hits: [{ ordinal: 1, offset: 11 }],
      });
      assert.deepEqual(yield* reader.client("SessionMatches", { text, session: older }), [
        { ordinal: 1, offset: 11, length: 4 },
      ]);
      assert.deepEqual((yield* reader.client("Search", { text, saidBy: "person" })).hits, []);
    }),
  ),
);
