import { randomUUID } from "node:crypto";

import { Array, Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readSessionCounts, readSessions } from "./listSessions.ts";
import { findMatches, searchHistory } from "./readHistory.ts";
import { sessionLibrary, workshop } from "./testSessions.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { HistoryRead, SearchResults, SessionList } from "@fleetfrog/protocol/domain/history";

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

  yield* record(Array.makeBy(501, () => ({ at: "2026-09-05T00:00:00Z", events: [say("Prune")] })));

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
  liveEffect(() =>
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
      const { record, database, account } = yield* sessionLibrary;

      const quiet = Array.makeBy(320, () => ({
        at: "2026-09-05T00:00:00Z",
        events: [say("Prune")],
      }));

      const [newest] = yield* record([{ at: "2026-09-09T00:00:00Z", events: [say("Valve")] }]);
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
      const { reader, repeated, rare, project, otherProject, limitReader } = yield* repeatedLongAgo;
      const { client } = reader;
      yield* limitReader([project]);

      assert.match(yield* client("Sessions", { text: "valve" }), {
        sessions: [{ session: rare, match: { snippet: "Valve closed" } }],
        before: null,
      });
      assert.match(yield* client("SessionCounts", { text: "valve" }), [{ project, sessions: 1 }]);
      assert.match(yield* client("SessionCounts", {}), [{ project, sessions: 502 }]);
      assert.equal(
        (yield* Effect.flip(client("Sessions", { projects: [project, otherProject] })))._tag,
        "Denied",
      );
      assert.deepEqual((yield* client("Search", { text: "valve", session: repeated })).hits, []);

      const denials = yield* Effect.all([
        Effect.flip(client("Outline", { session: repeated })),
        Effect.flip(client("Conversation", { session: repeated, from: 0 })),
        Effect.flip(client("Event", { session: repeated, ordinal: 1, offset: 0 })),
      ]);

      assert.deepEqual(
        denials.map(({ _tag }) => _tag),
        ["Denied", "Denied", "Denied"],
      );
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
  "every match in one session comes back at once, in order, with where it starts",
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
      assert.deepEqual(yield* reader.client("SessionMatches", { text: "gasket", session }), []);
    }),
  ),
);
