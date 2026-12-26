import { Effect, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { handedOver, sentFromThread } from "./apps/testT3Prompts.ts";
import { sessionLibrary } from "./testSessions.ts";

import type { Schema } from "effect";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { RecordedSession } from "./testSessions.ts";

const time = (minute: number) => new Date(Date.UTC(2026, 8, 1, 0, minute)).toISOString();
const said = (body: string, minute: number) => ({ kind: "assistant", body, at: time(minute) });
const counts = { input: 1000, cached: 0, output: 1000, reasoning: 0 };

const response = (minute: number) => ({
  kind: "usage",
  at: time(minute),
  model: "gpt-6.2-sol",
  request: null,
  last: counts,
  total: counts,
});

const ran = (
  request: string,
  [from, until]: readonly [number, number],
  events: readonly Schema.JsonObject[] = [],
): RecordedSession => ({
  at: time(from),
  events: [
    { kind: "user", body: request },
    response(from + 1),
    ...events,
    said(`Worked until ${until}.`, until),
  ],
});

const namesThread = (thread: string, call = `list-${thread}`) => [
  { kind: "call", call, name: "mcp__t3-code__t3_thread_list", body: "{}" },
  { kind: "result", call, body: JSON.stringify({ threads: [], currentThreadId: thread }) },
];

const listed = (client: Client, input: HistoryRead["Sessions"]) =>
  client("Sessions", input).pipe(
    Effect.map(({ sessions }) => sessions.map(Struct.pick(["session", "started"]))),
  );

const topLevel = (client: Client, input: HistoryRead["Sessions"] = {}) =>
  listed(client, { ...input, startedBy: null });

test(
  "a thread that moved between providers is one row, with its earlier sessions and what they started beneath",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;

      const [first] = yield* record([
        { ...ran("Plan the orchard", [0, 20], namesThread("orchard")), tool: "claude-code" },
      ]);

      const [digging] = yield* record([ran(sentFromThread("orchard", "Dig the holes"), [10, 15])]);
      const [second] = yield* record([ran(handedOver("orchard", 3), [30, 50])]);
      const [planting] = yield* record([ran(sentFromThread("orchard", "Plant them"), [40, 45])]);

      const [third] = yield* record([
        { ...ran(handedOver("orchard", 7), [60, 90]), tool: "claude-code" },
      ]);

      const [watering] = yield* record([ran(sentFromThread("orchard", "Water them"), [70, 75])]);

      assert.deepEqual(yield* topLevel(client), [{ session: third, started: 3 }]);
      assert.deepEqual(yield* listed(client, { startedBy: third }), [
        { session: watering, started: 0 },
        { session: second, started: 1 },
        { session: first, started: 1 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: second }), [
        { session: planting, started: 0 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: first }), [
        { session: digging, started: 0 },
      ]);

      const page = yield* client("Session", { session: third });
      assert.equal(page.session.started, 1);
      assert.equal((yield* client("Session", { session: first })).session.startedBy, null);
    }),
  ),
);

test(
  "the session a thread is working in now is in front, even when an earlier one was picked up again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [resumed, between] = yield* record([
        ran("Plan the orchard", [0, 90], namesThread("orchard")),
        ran(handedOver("orchard", 3), [30, 50]),
      ]);

      assert(between);
      assert.deepEqual(yield* topLevel(reader.client), [{ session: resumed, started: 1 }]);
      assert.deepEqual(yield* listed(reader.client, { startedBy: resumed }), [
        { session: between, started: 0 },
      ]);
    }),
  ),
);

test(
  "a thread another agent launched stays beneath it after changing provider",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;

      const [after] = yield* record([ran(handedOver("pond", 3), [40, 60])]);

      const [before] = yield* record([
        ran(sentFromThread("orchard", "Drain the pond"), [10, 20], namesThread("pond")),
      ]);

      const [launcher] = yield* record([ran("Plan it all", [0, 90], namesThread("orchard"))]);

      assert.deepEqual(yield* topLevel(client), [{ session: launcher, started: 1 }]);
      assert.deepEqual(yield* listed(client, { startedBy: launcher }), [
        { session: after, started: 1 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: after }), [
        { session: before, started: 0 },
      ]);
    }),
  ),
);

test(
  "threads that message each other are never hidden beneath one another",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;
      const { client } = reader;

      const [asked] = yield* record([ran("Plan it all", [0, 20], namesThread("orchard"))]);

      const [helper] = yield* record([
        ran(sentFromThread("orchard", "Drain the pond"), [10, 60], namesThread("pond")),
      ]);

      const [answered] = yield* record([
        ran(sentFromThread("pond", "The pond is dry"), [40, 90], namesThread("orchard", "again")),
      ]);

      assert.deepEqual(yield* topLevel(client), [{ session: answered, started: 1 }]);
      assert.deepEqual(yield* listed(client, { startedBy: answered }), [
        { session: asked, started: 1 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: asked }), [
        { session: helper, started: 0 },
      ]);
    }),
  ),
);

test(
  "an earlier session keeps its own row when the latest is filtered out or can't be read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const { client } = reader;

      const [first, second, third] = yield* record([
        ran("Plan the orchard", [0, 20], namesThread("orchard")),
        ran(handedOver("orchard", 3), [30, 50]),
        {
          ...ran(handedOver("orchard", 7), [60, 90]),
          tool: "claude-code",
          project: otherProject,
        },
      ]);

      assert(second && third);

      const apart = [
        { session: second, started: 0 },
        { session: first, started: 0 },
      ];

      assert.deepEqual(yield* topLevel(client), [{ session: third, started: 2 }]);
      assert.deepEqual(yield* topLevel(client, { tools: ["codex"] }), apart);
      yield* limitReader([project]);
      assert.deepEqual(yield* topLevel(client), apart);
    }),
  ),
);

test(
  "what a thread started stays beneath it when two of its sessions could have started it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const { client } = reader;

      const [resumed, between, planting] = yield* record([
        ran("Plan the orchard", [0, 90], namesThread("orchard")),
        { ...ran(handedOver("orchard", 3), [30, 50]), project: otherProject },
        ran(sentFromThread("orchard", "Plant them"), [40, 45]),
      ]);

      assert(between && planting);
      assert.deepEqual(yield* topLevel(client), [{ session: resumed, started: 2 }]);
      assert.deepEqual(yield* listed(client, { startedBy: resumed }), [
        { session: planting, started: 0 },
        { session: between, started: 0 },
      ]);

      const { session } = yield* client("Session", { session: planting });
      assert.deepEqual(session.startedBy, { kind: "app", session: null, title: null });

      yield* limitReader([project]);
      assert.deepEqual(yield* topLevel(client), [
        { session: planting, started: 0 },
        { session: resumed, started: 0 },
      ]);
    }),
  ),
);

test(
  "a thread that two sessions could have launched stays beneath them after changing provider",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const { client } = reader;

      const [before, after] = yield* record([
        ran(sentFromThread("orchard", "Drain the pond"), [40, 45], namesThread("pond")),
        ran(handedOver("pond", 3), [60, 70]),
      ]);

      assert(after);

      const [resumed, between] = yield* record([
        ran("Plan it all", [0, 90], namesThread("orchard")),
        { ...ran(handedOver("orchard", 3), [30, 50]), project: otherProject },
      ]);

      assert(between);
      assert.deepEqual(yield* topLevel(client), [{ session: resumed, started: 2 }]);
      assert.deepEqual(yield* listed(client, { startedBy: resumed }), [
        { session: after, started: 1 },
        { session: between, started: 0 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: after }), [
        { session: before, started: 0 },
      ]);

      yield* limitReader([project]);
      assert.deepEqual(yield* topLevel(client), [
        { session: after, started: 1 },
        { session: resumed, started: 0 },
      ]);
    }),
  ),
);

test(
  "a session keeps its own row when one that could have started it has moved to another thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const [stayed, moved, planting] = yield* record([
        ran("Plan the orchard", [0, 90], namesThread("orchard")),
        ran(handedOver("orchard", 3), [30, 50], namesThread("meadow")),
        ran(sentFromThread("orchard", "Plant them"), [40, 45]),
      ]);

      assert(moved && planting);
      assert.deepEqual(yield* topLevel(reader.client), [
        { session: planting, started: 0 },
        { session: moved, started: 0 },
        { session: stayed, started: 0 },
      ]);
    }),
  ),
);

test(
  "a thread keeps its own row for someone who can't open the session that shows who launched it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project, otherProject, limitReader } = yield* sessionLibrary;
      const { client } = reader;

      const [launcher, before, after] = yield* record([
        ran("Plan it all", [0, 90], namesThread("orchard")),
        {
          ...ran(sentFromThread("orchard", "Drain the pond"), [10, 20], namesThread("pond")),
          project: otherProject,
        },
        ran(handedOver("pond", 3), [40, 60]),
      ]);

      assert(before && after);
      assert.deepEqual(yield* topLevel(client), [{ session: launcher, started: 1 }]);

      yield* limitReader([project]);
      assert.deepEqual(yield* topLevel(client), [
        { session: after, started: 0 },
        { session: launcher, started: 0 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: launcher }), []);
    }),
  ),
);

test(
  "sessions that share a title and a folder, but not a thread, stay apart",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* sessionLibrary;

      const sessions = yield* record([
        ran("Plan the orchard", [0, 20], namesThread("orchard")),
        ran("Plan the orchard", [30, 50], namesThread("meadow")),
        ran("Plan the orchard", [60, 90]),
      ]);

      assert.deepEqual(
        yield* topLevel(reader.client),
        sessions.toReversed().map((session) => ({ session, started: 0 })),
      );
    }),
  ),
);

const purge = (
  { database, describer, account }: Effect.Success<typeof sessionLibrary>,
  session: string,
) =>
  SqlClient.SqlClient.use(
    (sql) => sql`select purge_codex_session(${account},${session}::uuid)`,
  ).pipe(Effect.provide(database), Effect.andThen(describer.describeUnread));

test(
  "a launched thread gets its own row when deleting a session leaves no certain place for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;
      const between = ran(handedOver("orchard", 3), [30, 50]);

      const [resumed, deleted, moved, , after] = yield* library.record([
        ran("Plan it all", [0, 90], namesThread("orchard")),
        between,
        { ...between, events: [...(between.events ?? []), ...namesThread("meadow")] },
        ran(sentFromThread("orchard", "Drain the pond"), [40, 45], namesThread("pond")),
        ran(handedOver("pond", 3), [60, 70]),
      ]);

      assert(deleted && moved && after);
      assert.deepEqual(yield* topLevel(client), [
        { session: moved, started: 0 },
        { session: resumed, started: 2 },
      ]);

      yield* purge(library, deleted);
      assert.deepEqual(yield* topLevel(client), [
        { session: after, started: 1 },
        { session: moved, started: 0 },
        { session: resumed, started: 0 },
      ]);
    }),
  ),
);

test(
  "deleting the latest session of a thread puts the next one in front",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;

      const [first, second, third] = yield* library.record([
        ran("Plan the orchard", [0, 20], namesThread("orchard")),
        ran(handedOver("orchard", 3), [30, 50]),
        ran(handedOver("orchard", 7), [60, 90]),
      ]);

      assert(second && third);
      yield* purge(library, third);

      assert.deepEqual(yield* topLevel(client), [{ session: second, started: 1 }]);
      assert.deepEqual(yield* listed(client, { startedBy: second }), [
        { session: first, started: 0 },
      ]);
    }),
  ),
);

const goOn = Effect.fnUntraced(function* (
  { database, describer, copyFinder }: Effect.Success<typeof sessionLibrary>,
  session: string,
  { kind, body, at }: ReturnType<typeof said>,
) {
  yield* SqlClient.SqlClient.use((sql) =>
    Effect.all([
      sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
        select owner,session,events,${kind},${body},false,${JSON.stringify({ kind, at })}
        from history_sessions where session=${session}`,
      sql`update history_sessions set events=events+1,target=target+1,active_at=${at}
        where session=${session}`,
    ]),
  ).pipe(Effect.provide(database));
  yield* describer.describeUnread;
  yield* copyFinder.findCopies;
});

const copyIsFork = Effect.fnUntraced(function* (
  { database, describer, copyFinder }: Effect.Success<typeof sessionLibrary>,
  copy: string,
) {
  yield* SqlClient.SqlClient.use(
    (sql) => sql`update history_sessions set fork_seen_at=now(),read_events=0
      where session=${copy}`,
  ).pipe(Effect.provide(database));
  yield* describer.describeUnread;
  yield* copyFinder.findCopies;
});

test(
  "a copy that only repeats an earlier session's calls stays in that session's thread",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;
      const original = ran("Plan the orchard", [0, 20], namesThread("orchard"));

      const [, latest] = yield* library.record([original, ran(handedOver("orchard", 3), [30, 90])]);

      const [copy] = yield* library.record([
        { ...original, events: [...(original.events ?? []), said("Compacted.", 25)] },
      ]);

      yield* copyIsFork(library, copy);

      assert(latest);
      assert.deepEqual(yield* topLevel(client), [{ session: latest, started: 1 }]);
      assert.deepEqual(yield* listed(client, { startedBy: latest }), [
        { session: copy, started: 0 },
      ]);
    }),
  ),
);

const hideOriginal = Effect.fnUntraced(function* (
  { database, project, otherProject, limitReader }: Effect.Success<typeof sessionLibrary>,
  original: string,
) {
  yield* SqlClient.SqlClient.use(
    (sql) => sql`update history_sessions set project=${otherProject} where session=${original}`,
  ).pipe(Effect.provide(database));
  yield* limitReader([project]);
});

test(
  "sessions placed by what a copy of the thread's first session says keep their own rows for someone who can't open it",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;

      const plan = ran(
        sentFromThread("garden", "Plan the orchard"),
        [10, 20],
        namesThread("orchard"),
      );

      const [launcher, original, copy, latest] = yield* library.record([
        ran("Plan it all", [0, 95], namesThread("garden")),
        plan,
        { ...plan, events: [...(plan.events ?? []), said("Compacted.", 25)] },
        ran(handedOver("orchard", 3), [30, 90]),
      ]);

      assert(original && copy && latest);
      yield* copyIsFork(library, copy);
      assert.deepEqual(yield* topLevel(client), [{ session: launcher, started: 1 }]);
      assert.deepEqual(yield* listed(client, { startedBy: launcher }), [
        { session: latest, started: 1 },
      ]);

      yield* hideOriginal(library, original);
      assert.deepEqual(yield* topLevel(client), [
        { session: latest, started: 0 },
        { session: copy, started: 0 },
        { session: launcher, started: 0 },
      ]);
    }),
  ),
);

test(
  "a session beneath one that is in front by what a copy says keeps its own row for someone who can't open that copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;
      const plan = ran("Plan the orchard", [0, 20], namesThread("orchard"));

      const [original, copy, earlier] = yield* library.record([
        plan,
        { ...plan, events: [...(plan.events ?? []), said("Compacted.", 90)] },
        ran(handedOver("orchard", 3), [30, 50]),
      ]);

      assert(copy && earlier);
      yield* copyIsFork(library, copy);
      assert.deepEqual(yield* topLevel(client), [{ session: copy, started: 1 }]);

      yield* hideOriginal(library, original);
      assert.deepEqual(yield* topLevel(client), [
        { session: earlier, started: 0 },
        { session: copy, started: 0 },
      ]);
    }),
  ),
);

test(
  "a fork stays in its own thread when the thread it was forked from changes provider",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;
      const original = ran("Plan the orchard", [0, 20], namesThread("orchard"));

      const [, fork] = yield* library.record([
        original,
        { ...original, events: [...(original.events ?? []), ...namesThread("pears")] },
      ]);

      assert(fork);
      yield* copyIsFork(library, fork);

      const [latest] = yield* library.record([ran(handedOver("orchard", 3), [30, 90])]);

      assert.deepEqual(yield* topLevel(client), [
        { session: latest, started: 0 },
        { session: fork, started: 0 },
      ]);
    }),
  ),
);

test(
  "a fork without a thread of its own leaves the group when its original goes on without it",
  liveEffect(() =>
    Effect.gen(function* () {
      const library = yield* sessionLibrary;
      const { client } = library.reader;
      const plan = ran("Plan the orchard", [0, 20], namesThread("orchard"));

      const [original, fork] = yield* library.record([
        plan,
        { ...plan, events: [...(plan.events ?? []), said("Compacted.", 25)] },
      ]);

      assert(fork);
      yield* copyIsFork(library, fork);
      const [latest] = yield* library.record([ran(handedOver("orchard", 3), [30, 90])]);
      assert.deepEqual(yield* topLevel(client), [{ session: latest, started: 1 }]);

      yield* goOn(library, original, said("Add a pear tree.", 40));

      assert.deepEqual(yield* topLevel(client), [
        { session: latest, started: 1 },
        { session: fork, started: 0 },
      ]);
      assert.deepEqual(yield* listed(client, { startedBy: latest }), [
        { session: original, started: 0 },
      ]);
    }),
  ),
);
