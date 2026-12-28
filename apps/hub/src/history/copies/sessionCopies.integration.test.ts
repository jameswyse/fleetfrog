import { randomUUID } from "node:crypto";

import { Array, Effect, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SubagentId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { execute } from "../../client/testInstallation.ts";
import { hubSessionId } from "../recordingId.ts";
import { claudeResponse, common, folder, header, line, origin, usageRead } from "../testHistory.ts";
import { sessionLibrary } from "../testSessions.ts";

import type { HistoryPosition } from "@fleetfrog/protocol/agent/history";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { SessionId } from "@fleetfrog/protocol/domain/history";

const time = (minute: number) => new Date(Date.UTC(2026, 5, 3, 10, minute)).toISOString();

const start = line({ ...common, at: time(0), kind: "session", body: folder });

const prompt = (body: string) => line({ ...common, kind: "user", body });

const reply = (minute: number, body: string) =>
  line({ ...common, at: time(minute), kind: "assistant", body });

const turn = (number: number) => [
  prompt(`Question ${number}`),
  line({
    ...common,
    at: time(number * 2),
    kind: "call",
    call: `call-${number}`,
    name: "Read",
    body: `pond-${number}`,
  }),
  line({ ...common, kind: "result", call: `call-${number}`, body: `Depth ${number}` }),
  reply(number * 2 + 1, `Answer ${number}`),
];

const turns = (count: number) => [start, ...Array.range(1, count).flatMap(turn)];

interface Recorded {
  readonly id: typeof SessionId.Type;
  readonly native: string;
  readonly position: HistoryPosition;
}

const recordings = Effect.gen(function* () {
  const hub = yield* sessionLibrary;
  const { history, machineId, claude, position, copyFinder } = hub;

  const append = Effect.fnUntraced(function* (
    pieces: readonly string[],
    {
      native = randomUUID(),
      from = null,
      parent = null,
      tool = claude.tool,
      after = position,
      target = pieces.length,
      startedIn = origin.folder,
    }: {
      native?: string;
      from?: Pick<Recorded, "native"> | null;
      parent?: Recorded | null;
      tool?: "claude-code" | "codex";
      after?: HistoryPosition;
      target?: number;
      startedIn?: string | null;
    } = {},
  ) {
    const session = parent && tool !== "codex" ? parent.native : native;
    const subagent = parent && tool !== "codex" ? SubagentId.make(native) : null;

    const appended = yield* history.append(machineId, {
      ...claude,
      tool,
      session,
      subagent,
      position: after,
      target,
      pieces,
      origin: {
        ...origin,
        folder: startedIn,
        forkedFrom: from && from.native,
        parent: parent && parent.native,
      },
    });

    return {
      appended,
      id: hubSessionId(tool, { session: NativeSessionId.make(session), subagent }),
      native,
    };
  });

  const upload = Effect.fnUntraced(function* (...input: Parameters<typeof append>) {
    const { appended, ...recorded } = yield* append(...input);
    assert(appended._tag === "Position");

    return { ...recorded, position: appended.position };
  });

  const record = (...input: Parameters<typeof append>) =>
    upload(...input).pipe(Effect.tap(copyFinder.findCopies));

  const markStartedBy = Effect.fnUntraced(function* (
    starter: Pick<Recorded, "id" | "native">,
    started: ReadonlyArray<Pick<Recorded, "id">>,
  ) {
    yield* hub.describer.describeUnread;
    const sql = yield* SqlClient.SqlClient;
    const ids = started.map(({ id }) => id);

    yield* sql`update history_sessions set sender=${starter.native},started_by=${starter.id} where ${sql.in("session", ids)}`;
  }, Effect.provide(hub.database));

  return { ...hub, append, upload, record, markStartedBy };
});

const bySession = <Row extends { readonly session: string }>(rows: ReadonlyArray<Row>) =>
  rows.toSorted((a, b) => (a.session < b.session ? -1 : 1));

const listed = (client: Client, search: { readonly text?: string; readonly limit?: number } = {}) =>
  client("Sessions", { ...search, startedBy: null }).pipe(
    Effect.map(({ sessions }) =>
      bySession(sessions.map(Struct.pick(["session", "conversation", "latest"]))),
    ),
  );

const alone = (session: typeof SessionId.Type) => ({
  session,
  conversation: session,
  latest: null,
});

test(
  "copies of a conversation are one row with the latest in front and its ID unchanged as copies arrive",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, project } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(2));
      assert.deepEqual(yield* listed(client), [alone(first.id)]);

      const second = yield* record(turns(3), { from: first });
      const row = { conversation: first.id, latest: null };
      assert.deepEqual(yield* listed(client), [{ ...row, session: second.id }]);

      const third = yield* record(turns(4), { from: second });
      assert.match((yield* client("Sessions", {})).sessions, [
        { ...row, session: third.id, prompts: 4 },
      ]);
      assert.match(yield* client("RecentSessions", { project }), [{ ...row, session: third.id }]);
      assert.match(yield* client("SessionCounts", {}), [{ project, sessions: 1 }]);

      const outline = (session: typeof SessionId.Type) => client("Outline", { session });
      assert.match(yield* outline(third.id), { session: { latest: null }, otherCopies: 2 });
      assert.match(yield* outline(first.id), { session: { latest: third.id }, otherCopies: 2 });
      assert.equal((yield* client("Session", { session: first.id })).events.length, 9);
    }),
  ),
);

test(
  "a fork with replies or tool calls of its own stays a separate row",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const main = yield* record(turns(3));
      const replied = yield* record([...turns(2), reply(5, "A different answer")], { from: main });

      const called = yield* record(
        [
          ...turns(1),
          line({ ...common, at: time(4), kind: "call", call: "own", name: "Read", body: "reeds" }),
        ],
        { from: main },
      );

      const repeated = yield* record([...turns(1), reply(5, "Answer 1")], { from: main });

      assert.deepEqual(
        yield* listed(reader.client),
        bySession([main, replied, called, repeated].map(({ id }) => alone(id))),
      );
    }),
  ),
);

test(
  "sessions that only share a start, a prompt or a parent stay separate",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const main = yield* record(turns(2));
      yield* record([start, prompt("Question 1")]);
      yield* record([start, prompt("Question 1"), reply(4, "Answer 1")]);
      yield* record(turns(2), { tool: "codex" });
      yield* record(turns(1), { parent: main, native: "one" });
      yield* record(turns(1), { parent: main, native: "two" });

      const rows = yield* listed(client);
      assert.equal(rows.length, 4);
      assert(rows.every(({ session, conversation }) => session === conversation));
      assert.match(yield* client("Outline", { session: main.id }), {
        subagents: 2,
        otherCopies: 0,
      });
    }),
  ),
);

test(
  "a copy that gains work of its own becomes a separate row, and the remaining copies stay together",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(1));
      const second = yield* record(turns(2), { from: first });
      const third = yield* record(turns(3), { from: second });
      assert.equal((yield* listed(client)).length, 1);

      const more = [prompt("Go back"), reply(30, "Taking another path")];
      yield* record(more, {
        native: second.native,
        after: second.position,
        target: turns(2).length + more.length,
      });

      const rows = yield* listed(client);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.find(({ session }) => session === second.id)?.latest, null);
      const { latest } = (yield* client("Session", { session: first.id })).session;
      assert(latest === second.id || latest === third.id);
    }),
  ),
);

test(
  "an earlier copy that someone returns to is the latest again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(1));

      const dated = (minute: number, body: string) =>
        line({ ...common, at: time(minute), kind: "user", body });

      const second = yield* record([...turns(1), dated(20, "Carry on")], { from: first });
      const row = { conversation: first.id, latest: null };
      assert.deepEqual(yield* listed(client), [{ ...row, session: second.id }]);

      yield* record([dated(30, "One more thing")], {
        native: first.native,
        after: first.position,
        target: turns(1).length + 1,
      });

      assert.deepEqual(yield* listed(client), [{ ...row, session: first.id }]);
    }),
  ),
);

test(
  "a copy that leaves its conversation joins another that holds all its work",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const shared = reply(20, "Plant the reeds");
      const first = yield* record(turns(1));
      const second = yield* record([...turns(1), reply(30, "Drain the pond")], { from: first });
      const third = yield* record([...turns(1), shared, reply(21, "Water them")], { from: first });

      yield* record([shared], {
        native: first.native,
        after: first.position,
        target: turns(1).length + 1,
      });

      assert.deepEqual(
        yield* listed(client),
        bySession([{ session: third.id, conversation: first.id, latest: null }, alone(second.id)]),
      );
    }),
  ),
);

test(
  "re-uploading the latest copy with other work in it brings the earlier one back as its own row",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(3));
      const second = yield* record(turns(4), { from: first });
      assert.match(yield* listed(client), [{ session: second.id }]);

      assert(!("forkedFrom" in (yield* client("Outline", { session: second.id }))));

      const rewritten = Array.range(3, 9).map((minute) => reply(minute * 3, `Changed ${minute}`));
      yield* record([...turns(3), ...rewritten], { native: second.native, from: first });
      assert.equal((yield* listed(client)).length, 1);

      yield* record([...turns(2), ...rewritten, ...rewritten], {
        native: second.native,
        from: first,
      });
      assert.deepEqual(yield* listed(client), bySession([alone(first.id), alone(second.id)]));
    }),
  ),
);

const notice = line({ ...common, at: time(6), kind: "system", body: "Interrupted" });

const interrupted = Effect.gen(function* () {
  const hub = yield* recordings;
  const { record } = hub;
  const lost = prompt("Check the heron nest");
  const older = yield* record([...turns(2), lost]);
  const newer = yield* record([...turns(2), lost, notice], { from: older });
  const latest = yield* record(turns(3), { from: newer });

  return { ...hub, older, newer, latest };
});

test(
  "what only an earlier copy holds is found once and named in the latest",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* interrupted;
      const { reader, database, project, otherProject, newer, older, latest } = hub;
      const { client } = reader;
      const search = { text: "heron nest" };
      const only = { session: newer.id, ordinal: 9 };

      assert.match((yield* client("Search", search)).hits, [{ ...only, latest: latest.id }]);
      assert.match((yield* client("Sessions", search)).sessions, [
        { session: newer.id, conversation: older.id, latest: latest.id, match: { ordinal: 9 } },
      ]);
      assert.match(yield* client("SessionCounts", search), [{ sessions: 1 }]);
      assert.match((yield* client("Outline", { session: latest.id })).earlierCopies, [
        {
          session: newer.id,
          prompts: 3,
          onlyHere: [{ ordinal: 9, text: "Check the heron nest" }],
        },
        { session: older.id, prompts: 3, onlyHere: [] },
      ]);
      assert.match((yield* client("Search", { ...search, session: older.id })).hits, [
        { session: older.id, ordinal: 9 },
      ]);

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set title='Check the heron nest',read_events=events where session=${latest.id}`,
      ).pipe(Effect.provide(database));

      const { sessions } = yield* client("Sessions", search);
      assert.deepEqual(
        sessions.map(({ session, match }) => ({ session, match })),
        [{ session: latest.id, match: undefined }],
      );
      assert.match(yield* client("SessionCounts", search), [{ sessions: 1 }]);
      assert.match((yield* client("Sessions", { ...search, saidBy: "person" })).sessions, [
        { session: newer.id, match: { ordinal: 9 } },
      ]);

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set assigned_project=${otherProject} where session=${latest.id}`,
      ).pipe(Effect.provide(database));

      assert.match((yield* client("Sessions", { ...search, projects: [project] })).sessions, [
        { session: newer.id, match: { ordinal: 9 } },
      ]);
      assert.match((yield* client("Sessions", { ...search, projects: [otherProject] })).sessions, [
        { session: latest.id },
      ]);

      const starter = yield* hub.record([start, prompt("Fetch the ladder")]);

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set started_by=${starter.id} where session=${newer.id}`,
      ).pipe(Effect.provide(database));

      assert.match((yield* client("Sessions", { ...search, startedBy: starter.id })).sessions, [
        { session: newer.id, match: { ordinal: 9 } },
      ]);
    }),
  ),
);

test(
  "a conversation is found once by a file it edited, in the latest copy that recorded the edit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, history, machineId, claude, record, older, newer, latest } =
        yield* interrupted;

      const { client } = reader;
      const helper = yield* record([start], { parent: older, native: "helper" });

      const edit = Effect.fnUntraced(function* (
        { native, position }: Pick<typeof older, "native" | "position">,
        path: string,
        subagent: typeof SubagentId.Type | null = null,
      ) {
        const saved = yield* history.activity(machineId, {
          ...claude,
          session: native,
          subagent,
          transcript: position,
          rows: [
            {
              kind: "tool",
              key: "edit",
              at: time(5),
              event: 0,
              outcome: "ok",
              files: [{ path: `${folder}/${path}`, added: 1, removed: 0 }],
            },
          ],
        });

        assert.equal(saved._tag, "Position");
      });

      const found = client("Sessions", { edited: "nest.ts" });
      yield* edit(older, "src/nest.ts");
      yield* edit(newer, "src/nest.ts");
      yield* edit({ ...helper, native: older.native }, "src/egg.ts", SubagentId.make("helper"));

      assert.deepEqual(
        (yield* found).sessions.map((one) => [one.session, one.latest]),
        [[newer.id, latest.id]],
      );
      assert.match(yield* client("SessionCounts", { edited: "nest.ts" }), [{ sessions: 1 }]);

      const asked = { edited: "nest.ts", text: "Question 1" };

      assert.deepEqual(
        (yield* client("Sessions", asked)).sessions.map((one) => one.session),
        [newer.id],
      );
      assert.match(yield* client("SessionCounts", asked), [{ sessions: 1 }]);

      assert.match((yield* client("EditedFiles", { session: latest.id })).files, [
        { path: `${folder}/src/egg.ts`, last: { session: helper.id } },
      ]);

      yield* edit(latest, "src/nest.ts");

      assert.deepEqual(
        (yield* found).sessions.map((one) => one.session),
        [latest.id],
      );
      assert.match(yield* client("SessionCounts", { edited: "nest.ts" }), [{ sessions: 1 }]);
    }),
  ),
);

test(
  "a conversation that moved to another folder is found in each folder it ran in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, database } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(2), { startedIn: "/srv/orchard" });

      const second = yield* record(turns(3), { from: first, startedIn: "/srv/orchard-two" });

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set title='Drain the pond',read_events=events`,
      ).pipe(Effect.provide(database));

      for (const [startedIn, { id }] of [
        ["/srv/orchard", first],
        ["/srv/orchard-two", second],
        ["/srv", second],
      ] as const) {
        for (const search of [{}, { text: "Question 1" }, { text: "Drain the pond" }]) {
          const asked = { ...search, folder: startedIn };

          assert.deepEqual(
            (yield* client("Sessions", asked)).sessions.map((one) => one.session),
            [id],
          );
          assert.match(yield* client("SessionCounts", asked), [{ sessions: 1 }]);
        }
      }
    }),
  ),
);

test(
  "a folder's sessions sit once beneath the copies of their starter that ran there",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload, copyFinder, markStartedBy } = yield* recordings;
      const { client } = reader;
      const here = { startedIn: "/srv/orchard" };
      const away = { startedIn: "/srv/pond" };
      const first = yield* record(turns(2), here);
      const second = yield* record(turns(3), { ...here, from: first });
      yield* record(turns(4), { ...away, from: second });

      const task = (count: number) => [
        start,
        prompt("Prune the pear tree"),
        ...Array.range(1, count).map((step) => reply(step, `Pruned ${step}`)),
      ];

      const child = yield* upload(task(2), here);
      yield* markStartedBy(first, [child]);
      const moved = yield* upload(task(3), { ...away, from: child });
      yield* markStartedBy(first, [moved]);
      yield* copyFinder.findCopies;

      const asked = { folder: "/srv/orchard" };

      assert.match((yield* client("Sessions", { ...asked, startedBy: null })).sessions, [
        { session: second.id, started: 1 },
      ]);
      assert.match((yield* client("Sessions", { ...asked, startedBy: second.id })).sessions, [
        { session: child.id },
      ]);
      assert.match(yield* client("SessionCounts", asked), [{ sessions: 2 }]);
    }),
  ),
);

test(
  "what only an earlier copy holds is still named when events are added in front of it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, upload, newer, latest } = yield* interrupted;
      const queued = line({ ...common, at: time(1), kind: "user", body: "Question 1b" });
      const [opening = start, ...rest] = turns(2);

      yield* upload([opening, queued, queued, ...rest, prompt("Check the heron nest"), notice], {
        native: newer.native,
      });

      const { earlierCopies } = yield* reader.client("Outline", { session: latest.id });
      assert.match(earlierCopies[0], {
        session: newer.id,
        onlyHere: [{ ordinal: 11, text: "Check the heron nest" }],
      });
    }),
  ),
);

test(
  "an earlier copy collected before compactions had their own kind holds nothing the latest lacks",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const summary = "This session continues an earlier one";
      const first = yield* record([...turns(1), prompt(summary), ...turn(2)]);
      const compaction = line({ ...common, kind: "compaction", body: summary });

      const second = yield* record([...turns(1), compaction, ...turn(2), ...turn(3)], {
        from: first,
      });

      const { earlierCopies } = yield* reader.client("Outline", { session: second.id });
      assert.match(earlierCopies, [{ session: first.id, onlyHere: [] }]);
    }),
  ),
);

test(
  "a person's words only an earlier copy holds are found even when an agent repeated them later",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const first = yield* record([...turns(1), prompt("Dredge the inlet")]);

      const latest = yield* record([...turns(2), reply(9, "Shall I dredge the inlet?")], {
        from: first,
      });

      const search = { text: "dredge the inlet", saidBy: "person" } as const;

      assert.match((yield* reader.client("Sessions", search)).sessions, [
        { session: first.id, latest: latest.id },
      ]);
      assert.match((yield* reader.client("Search", search)).hits, [{ session: first.id }]);
    }),
  ),
);

test(
  "words the latest copy also has are found only there",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const first = yield* record([...turns(1), prompt("Is the C++ parser done?")]);

      const latest = yield* record([...turns(2), reply(9, "The C++ parser is done")], {
        from: first,
      });

      for (const text of ["parser", "c++"]) {
        assert.match((yield* reader.client("Sessions", { text })).sessions, [
          { session: latest.id, latest: null },
        ]);
      }
    }),
  ),
);

test(
  "a prompt sent again in the latest copy is no longer only in an earlier one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const lost = prompt("Check the heron nest");
      const older = yield* record([...turns(2), lost]);
      const latest = yield* record(turns(3), { from: older });
      const again = [lost, reply(8, "Two eggs")];

      yield* record(again, {
        native: latest.native,
        after: latest.position,
        target: turns(3).length + again.length,
      });

      assert.match((yield* client("Search", { text: "heron nest" })).hits, [
        { session: latest.id, latest: null },
      ]);
      assert.match((yield* client("Outline", { session: latest.id })).earlierCopies, [
        { session: older.id, onlyHere: [] },
      ]);
    }),
  ),
);

test(
  "a prompt two earlier copies hold stays searchable after one becomes a fork and is deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, record } = yield* recordings;
      const { client } = reader;
      const lost = prompt("Check the heron nest");
      const older = yield* record([...turns(2), lost]);
      const middle = yield* record([...turns(2), lost, notice], { from: older });
      yield* record(turns(3), { from: middle });
      const own = [reply(30, "Two eggs")];

      yield* record(own, {
        native: middle.native,
        after: middle.position,
        target: turns(2).length + 2 + own.length,
      });

      const purge = { _tag: "Purge", session: middle.id, otherCopies: 0 };
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.match((yield* client("Search", { text: "heron nest" })).hits, [{ session: older.id }]);
    }),
  ),
);

test(
  "a reply that a rewritten copy dropped stays listed when a newer copy arrives at the same time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload } = yield* recordings;
      const { client } = reader;
      const older = yield* record([...turns(2), reply(6, "A kingfisher")]);

      const middle = yield* record([...turns(2), reply(6, "A kingfisher"), ...turn(4)], {
        from: older,
      });

      const rewritten = [...turns(2), ...turn(4), ...turn(5)];
      yield* upload(rewritten, { native: middle.native, from: older });
      const latest = yield* record([...rewritten, ...turn(6)], { from: middle });

      assert.deepEqual(
        (yield* listed(client)).map(({ session }) => session),
        [older.id, latest.id].toSorted(),
      );
      assert.match((yield* client("Search", { text: "kingfisher" })).hits, [{ session: older.id }]);
    }),
  ),
);

test(
  "a new copy counts towards its conversation until the moment it joins",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload, copyFinder, database } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(1));

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.andThen(
          sql`create function refuse_joining() returns trigger language plpgsql as
            $$ begin raise exception 'interrupted'; end $$`,
          sql`create trigger refuse_joining before update on history_sessions for each row
            when (new.copy_of is not null) execute function refuse_joining()`,
        ),
      ).pipe(Effect.provide(database));

      yield* upload(turns(2), { from: first });
      yield* Effect.exit(copyFinder.findCopies);
      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 1 });
    }),
  ),
);

test(
  "a word in over a thousand messages still finds the conversation whose earlier copy alone has it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, database } = yield* recordings;
      const { client } = reader;
      const older = yield* record([...turns(1), prompt("Count the reeds")]);
      const latest = yield* record(turns(2), { from: older });

      const crowded = yield* record([
        line({ ...common, at: time(-60), kind: "session", body: folder }),
        reply(-50, "Reeds everywhere"),
      ]);

      yield* record([
        line({ ...common, at: time(-90), kind: "session", body: folder }),
        reply(-80, "Reeds by the gate"),
      ]);

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.andThen(
          sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
            select owner,session,n,kind,body,prompt,details
            from history_events cross join generate_series(2,1101) n
            where session=${crowded.id} and ordinal=1`,
          sql`update history_sessions set events=1102,target=1102,compared_events=1102
            where session=${crowded.id}`,
        ),
      ).pipe(Effect.provide(database));

      assert.deepEqual(yield* listed(client, { text: "reeds", limit: 1 }), [
        { session: older.id, conversation: older.id, latest: latest.id },
      ]);
    }),
  ),
);

test(
  "text every copy holds is found once, in the latest",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, older, latest } = yield* interrupted;
      const { client } = reader;
      const search = { text: "Answer 2" };

      assert.match((yield* client("Search", search)).hits, [{ session: latest.id, latest: null }]);
      assert.deepEqual(yield* listed(client, search), [
        { session: latest.id, conversation: older.id, latest: null },
      ]);
      assert.match(yield* client("SessionCounts", search), [{ sessions: 1 }]);
    }),
  ),
);

test(
  "sessions started from any copy sit beneath the conversation",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, upload, copyFinder, markStartedBy } = yield* recordings;
      const { client } = reader;
      const first = yield* upload(turns(1));
      const second = yield* upload(turns(2), { from: first });
      const children = [yield* upload([start]), yield* upload([start])];
      const [early, late] = children;
      assert(early && late);

      yield* markStartedBy(first, [early]);
      yield* markStartedBy(second, [late]);
      yield* copyFinder.findCopies;

      const [row, ...others] = (yield* client("Sessions", { startedBy: null })).sessions;
      assert.match(row, { session: second.id, started: 2 });
      assert.deepEqual(others, []);

      for (const starter of [first, second]) {
        const beneath = yield* client("Sessions", { startedBy: starter.id });
        assert.deepEqual(
          beneath.sessions.map(({ session }) => session).toSorted(),
          children.map(({ id }) => id).toSorted(),
        );
        assert.match(yield* client("Session", { session: starter.id }), {
          session: { started: 2 },
        });
      }
    }),
  ),
);

test(
  "a conversation that a session started is one entry in its timeline, with what every copy used",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, upload, copyFinder, usageCounter, markStartedBy } = yield* recordings;
      const { client } = reader;

      const starter = yield* upload([
        start,
        line({ ...common, at: time(0), kind: "user", body: "Survey the pond" }),
      ]);

      const spent = (message: string, minute: number) => claudeResponse(message, time(minute), 20);
      const first = yield* upload([...turns(1), spent("one", 3)]);
      const second = yield* upload([...turns(2), spent("two", 5)], { from: first });

      yield* markStartedBy(starter, [first, second]);
      yield* copyFinder.findCopies;
      yield* usageCounter.countStale;

      assert.match(yield* client("Timeline", { session: starter.id, order: "cost" }), {
        prompts: [
          {
            startedCount: 1,
            started: [
              {
                session: second.id,
                tokens: { input: 20, cacheRead: 200, cacheWrite: 10, output: 40 },
              },
            ],
          },
        ],
      });

      const { prompts, started } = yield* client("Outline", { session: starter.id });
      const [asked] = prompts;
      assert(asked);
      assert.match(started, [{ session: second.id, prompt: asked.ordinal }]);

      for (const copy of [first, second]) {
        assert.match(yield* client("Outline", { session: copy.id }), {
          startingPrompt: { ordinal: asked.ordinal },
        });
      }
    }),
  ),
);

test(
  "a client that can read only an earlier copy sees it as a session of its own",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* interrupted;
      const { reader, rpc, owner, project, otherProject, limitReader, database } = hub;
      const { older, newer, latest } = hub;
      const { client } = reader;

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set assigned_project=${otherProject} where session=${latest.id}`,
      ).pipe(Effect.provide(database));

      const dashboard = (yield* rpc(owner, { _tag: "Sessions" })).value;
      assert.match(dashboard, { sessions: [{ session: latest.id }] });

      yield* limitReader([project]);
      const rows = yield* listed(client);
      assert.deepEqual(
        rows.map(({ session }) => session).toSorted(),
        [older.id, newer.id].toSorted(),
      );
      assert(rows.every((row) => row.latest === null && row.conversation === row.session));
      assert.equal((yield* client("Sessions", { folder })).sessions.length, 2);

      for (const copy of [older, newer]) {
        assert.match(yield* client("Outline", { session: copy.id }), {
          session: { latest: null },
          otherCopies: 0,
          earlierCopies: [],
        });
      }

      const { hits } = yield* client("Search", { text: "Answer 2" });
      assert.deepEqual(
        hits.map(({ session }) => session).toSorted(),
        [older.id, newer.id].toSorted(),
      );
      assert(hits.every((hit) => hit.latest === null));
      assert.notContains(JSON.stringify([rows, hits]), latest.id);
      assert.equal(
        (yield* client("Outline", { session: latest.id }).pipe(Effect.flip))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "a client that can read only the latest copy learns nothing about the earlier ones",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* interrupted;
      const { reader, otherProject, limitReader, database, latest } = hub;
      const { client } = reader;

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set assigned_project=${otherProject} where session=${latest.id}`,
      ).pipe(Effect.provide(database));
      yield* limitReader([hub.project, otherProject]);
      assert.equal((yield* listed(client)).length, 1);

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set project=${otherProject} where session=${latest.id}`,
      ).pipe(Effect.provide(database));
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set project=null where session<>${latest.id}`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(yield* listed(client), [alone(latest.id)]);
      assert.match(yield* client("Outline", { session: latest.id }), {
        otherCopies: 0,
        earlierCopies: [],
      });
      assert.deepEqual((yield* client("Search", { text: "heron nest" })).hits, []);
    }),
  ),
);

test(
  "deleting a conversation deletes every copy with its subagents, once the number matches",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, record, append } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(1));
      yield* record([start], { parent: first, native: "helper" });
      const second = yield* record(turns(2), { from: first });
      const unrelated = yield* record([start, prompt("Another pond"), reply(9, "Hello")]);

      const purge = (otherCopies: number) =>
        rpc(owner, { _tag: "Purge", session: second.id, otherCopies });

      assert.equal((yield* purge(0)).outcome, "Conflict");
      assert.equal((yield* listed(client)).length, 2);

      assert.equal((yield* purge(1)).outcome, "Success");
      assert.equal((yield* purge(1)).outcome, "Success");
      assert.deepEqual(yield* listed(client), [alone(unrelated.id)]);
      assert.equal((yield* rpc(owner, { _tag: "PurgeCount" })).value, 3);

      const late = yield* append(turns(3), { from: second });
      assert.equal(late.appended._tag, "Held");
      assert.deepEqual(yield* listed(client), [alone(unrelated.id)]);
    }),
  ),
);

test(
  "deleting a conversation includes a copy that is still uploading",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, record, append } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(2));
      const partial = turns(2).slice(0, 4);
      const copy = yield* record(partial, { from: first, target: 20 });
      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 1 });

      const purge = { _tag: "Purge", session: first.id, otherCopies: 1 };
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.deepEqual(yield* listed(client), []);

      const rest = yield* append(turns(2).slice(4), {
        native: copy.native,
        after: copy.position,
        target: 20,
      });

      assert.equal(rest.appended._tag, "Held");
    }),
  ),
);

test(
  "deleting a session that is still uploading includes a copy that finished first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, record } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(2).slice(0, 4), { target: 20 });
      yield* record(turns(2), { from: first });
      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 1 });

      const purge = { _tag: "Purge", session: first.id, otherCopies: 1 };
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.deepEqual(yield* listed(client), []);
    }),
  ),
);

test(
  "a session that is still uploading takes in the whole conversation its copy belongs to",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const { client } = reader;
      const first = yield* record(turns(2).slice(0, 4), { target: 20 });
      const second = yield* record(turns(2), { from: first });
      yield* record(turns(3), { from: second });

      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 2 });
    }),
  ),
);

test(
  "a fork with replies of its own doesn't count as a copy when it uploads again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload } = yield* recordings;
      const { client } = reader;
      const first = yield* record([...turns(1), reply(10, "Plant reeds")]);
      const own = [...turns(1), reply(11, "Drain the pond")];
      const fork = yield* record(own, { from: first });
      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 0 });

      yield* upload([...own, reply(12, "Fill it again")], { native: fork.native, from: first });
      assert.match(yield* client("Outline", { session: first.id }), { otherCopies: 0 });
    }),
  ),
);

test(
  "a session with the same ID in another account doesn't count as a copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, database } = yield* recordings;
      const { client } = reader;
      const session = yield* record(turns(1));

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.andThen(
          sql`insert into users(id,email,display_name,role,created_at)
            values ('neighbour','neighbour@example.test','Neighbour','member',now())`,
          sql`insert into history_sessions(owner,session,machine,events,target,started_at)
            values ('neighbour',${session.id},'barn',1,1,${time(-5)})`,
        ),
      ).pipe(Effect.provide(database));

      assert.match(yield* client("Outline", { session: session.id }), { otherCopies: 0 });

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
            select 'neighbour',session,ordinal,'user',body,true,details from history_events
            where session=${session.id}`,
      ).pipe(Effect.provide(database));

      const { hits } = yield* client("Search", { text: "Answer", saidBy: "agent" });
      assert.match(hits, [{ session: session.id, kind: "assistant" }]);
      assert.deepEqual((yield* client("Search", { text: "Answer", saidBy: "person" })).hits, []);
    }),
  ),
);

test(
  "moving a conversation moves every copy, and a new copy joins it there from its first upload",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* recordings;
      const { reader, rpc, owner, record, upload, project, otherProject, limitReader } = hub;
      const { client } = reader;
      const first = yield* record(turns(1));
      const second = yield* record(turns(2), { from: first });
      const move = { _tag: "Move", session: second.id, from: project, project: otherProject };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");

      const third = yield* upload(turns(3), { from: second });

      for (const { id } of [first, second, third]) {
        assert.match(yield* client("Session", { session: id }), {
          session: { project: otherProject },
        });
      }

      yield* limitReader([project]);
      assert.deepEqual(yield* listed(client), []);
    }),
  ),
);

test(
  "a Codex fork of a moved session goes to the project its folder matches",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, upload, project, otherProject, copyFinder } = yield* recordings;
      const tool = "codex";
      const main = yield* upload(turns(1), { tool });
      const move = { _tag: "Move", session: main.id, from: project, project: otherProject };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      const fork = yield* upload(turns(1), { tool, from: main });
      yield* copyFinder.findCopies;
      assert.match(yield* reader.client("Session", { session: fork.id }), { session: { project } });
      assert.deepEqual(yield* listed(reader.client), bySession([alone(main.id), alone(fork.id)]));
      assert.equal(
        (yield* rpc(owner, { ...move, from: otherProject, project })).outcome,
        "Success",
      );
      yield* copyFinder.findCopies;
      assert.equal((yield* listed(reader.client)).length, 1);
    }),
  ),
);

test(
  "a conversation costs what all its copies used, counted once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, usageCounter, project } = yield* recordings;
      const { client } = reader;

      const spent = (message: string, minute: number) =>
        claudeResponse(message, time(minute), 20).replace("heron", "claude-sonnet-4-5");

      const first = yield* record([...turns(1), spent("one", 3)]);
      yield* record([start, spent("helper", 4)], { parent: first, native: "helper" });
      const second = yield* record([...turns(2), spent("two", 5)], { from: first });
      yield* usageCounter.countStale;

      const usage = yield* client("Usage", { ...usageRead, by: "project" });
      assert.match(usage.groups, [{ id: project, sessions: 2 }]);
      assert.match(usage.topSessions, {
        cost: [{ session: second.id }],
        tokens: [{ session: second.id, tokens: 405 }],
      });

      const outline = yield* client("Outline", { session: second.id });
      assert.deepEqual(outline.tokens, { known: 270, complete: true });
      assert.match(outline, { subagents: 1 });
      assert.match(yield* client("Outline", { session: first.id }), {
        tokens: outline.tokens,
        cost: outline.cost,
        subagents: 1,
      });
    }),
  ),
);

test(
  "a copied conversation's prompts show what every copy used, and add up to its total",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload, usageCounter, markStartedBy } = yield* recordings;
      const { client } = reader;

      const ask = (minute: number) =>
        line({ ...common, at: time(minute), kind: "user", body: `Question at ${minute}` });

      const spent = (message: string, minute: number, output: number) =>
        claudeResponse(message, time(minute), output).replace("heron", "claude-sonnet-4-5");

      const opening = [start, ask(1), reply(2, "Yes")];
      const middle = [ask(10), reply(11, "Done")];
      const later = [ask(20), reply(21, "Again")];

      const first = yield* record([
        ...opening,
        spent("one", 2, 20),
        ...middle,
        spent("two", 11, 40),
      ]);

      const helper = yield* record(
        [line({ ...common, at: time(12), kind: "session", body: folder }), spent("dig", 13, 900)],
        { parent: first, native: "helper" },
      );

      const second = yield* record(
        [...opening, ...middle, ...later, spent("three", 21, 80), ask(25)],
        { from: first },
      );

      const latest = yield* record(
        [...opening, spent("one", 2, 1), ...middle, ...later, ask(30), spent("four", 31, 160)],
        { from: second },
      );

      yield* usageCounter.countStale;

      const session = latest.id;
      const timeline = yield* client("Timeline", { session, order: "time" });
      const usage = yield* client("Usage", { ...usageRead, by: "project" });
      const outputs = timeline.prompts.map(({ tokens }) => tokens?.output);

      assert.deepEqual(outputs, [20, 940, 80, 160]);
      assert.match(timeline.prompts[1]?.started, [{ session: helper.id, kind: "subagent" }]);
      assert.match(timeline.total, { complete: true, tokens: { output: 1200 } });
      assert.equal(timeline.latest, null);
      assert(timeline.total.cost !== null);
      assert.close(usage.total.cost ?? 0, timeline.total.cost, 1e-9);
      assert.close(
        timeline.prompts.reduce((sum, { cost }) => sum + (cost ?? 0), 0),
        timeline.total.cost,
        1e-9,
      );

      const totals = yield* client("PromptTotals", { session });
      assert.deepEqual(
        totals.map(({ cost }) => cost?.known ?? null),
        timeline.prompts.map(({ cost }) => cost),
      );

      const [, digging] = timeline.prompts;
      assert(digging && digging.cost !== null);
      const steps = yield* client("PromptSteps", { session, at: digging.ordinal });
      assert.match(steps.runs, [
        { session, cost: { known: digging.cost, complete: true } },
        { session: helper.id, parent: 0 },
      ]);

      const repeated = yield* client("PromptSteps", { session, at: 1 });

      const replies = repeated.runs.flatMap((run) =>
        run.steps.flatMap((step) => (step.kind === "reply" ? [step.tokens?.output] : [])),
      );

      assert.deepEqual(replies, [20]);

      const started = yield* upload([
        line({ ...common, at: time(35), kind: "session", body: folder }),
      ]);

      yield* markStartedBy(latest, [started]);

      const whole = yield* client("Timeline", { session, order: "time" });
      assert.match(whole.prompts.at(-1)?.started, [{ session: started.id, kind: "app" }]);

      const earlier = yield* client("Timeline", { session: first.id, order: "time" });
      assert.equal(earlier.latest, session);
      assert.deepEqual(
        earlier.prompts.map(({ startedCount }) => startedCount),
        [0, 1],
      );

      const [, asked] = earlier.prompts;
      const last = whole.prompts.at(-1);
      assert(asked && last);
      const openedEarlier = yield* client("Outline", { session: first.id });
      assert.match(openedEarlier.started, [{ session: helper.id, prompt: asked.ordinal }]);

      const openedLatest = yield* client("Outline", { session });
      assert.match(openedLatest.started, [
        { session: helper.id, prompt: digging.ordinal },
        { session: started.id, prompt: last.ordinal },
      ]);
    }),
  ),
);

test(
  "what only an earlier copy used counts in the conversation's total, under none of its prompts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, usageCounter } = yield* recordings;
      const { client } = reader;
      const lost = claudeResponse("lost", time(3), 20);
      const first = yield* record([...turns(1), lost]);
      const second = yield* record(turns(2), { from: first });
      yield* usageCounter.countStale;

      const { total, prompts } = yield* client("Timeline", { session: second.id, order: "time" });
      assert.match(total.tokens, { output: 20 });
      assert.deepEqual(
        prompts.map(({ tokens }) => tokens),
        [null, null],
      );
    }),
  ),
);

test(
  "a top session's whole cost is what its page shows, with days, copies and forks outside the period",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload, usageCounter } = yield* recordings;
      const { client } = reader;

      const spent = (message: string, at: string) =>
        claudeResponse(message, at, 20).replace("heron", "claude-sonnet-4-5");

      const nextDay = "2026-06-04";
      const first = yield* record([...turns(1), spent("one", time(3))]);
      yield* record([start, spent("helper", time(4))], { parent: first, native: "helper" });

      const second = yield* record([...turns(2), spent("two", `${nextDay}T10:00:00Z`)], {
        from: first,
      });

      yield* upload([...turns(1), spent("three", time(5))], { from: second });
      yield* usageCounter.countStale;

      const usage = yield* client("Usage", { ...usageRead, from: nextDay, to: nextDay });
      const [top] = usage.topSessions.cost;
      const { cost } = yield* client("Outline", { session: second.id });

      assert(top !== undefined && top.cost !== null && cost !== null);
      assert.equal(top.session, second.id);
      assert.deepEqual(top.wholeCost, cost);
      assert.equal(Math.round(cost.known / top.cost), 4);
    }),
  ),
);

test(
  "a retimed full Codex copy needs a recorded source and separates when either branch changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, upload, copyFinder } = yield* recordings;
      const tool = "codex";
      const main = yield* record(turns(2), { tool });
      const retimed = turns(2).map((row) => row.replace("T10:", "T11:"));
      const copy = yield* record(retimed, { tool, from: main });
      assert.match(yield* listed(reader.client), [{ session: copy.id }]);

      const unrelated = yield* record(
        retimed.map((row) => row.replace("T11:", "T12:")),
        { tool },
      );

      const fork = yield* record(
        retimed.map((row) => row.replace("Question 2", "A different prompt")),
        { tool, from: main },
      );

      assert.deepEqual(
        (yield* listed(reader.client)).map(({ session }) => session),
        bySession([copy, fork, unrelated].map(({ id }) => alone(id))).map(({ session }) => session),
      );

      yield* upload([prompt("Another question")], {
        native: copy.native,
        tool,
        after: copy.position,
        target: retimed.length + 1,
      });
      const separate = bySession([main, copy, unrelated, fork].map(({ id }) => alone(id)));
      assert.deepEqual(yield* listed(reader.client), separate);
      yield* copyFinder.findCopies;
      assert.deepEqual(yield* listed(reader.client), separate);
    }),
  ),
);

test(
  "Codex copies of copies keep the original prompt's cost when only the original has token counts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, usageCounter } = yield* recordings;
      const tool = "codex";

      const messages = [
        start,
        line({ ...common, at: time(1), kind: "user", body: "Water the trees" }),
        reply(2, "Done"),
      ];

      const last = { input: 400, output: 100, cached: 0, reasoning: 0 };

      const charge = line({
        ...common,
        at: time(2),
        kind: "usage",
        model: "gpt-5",
        turn: "turn",
        request: null,
        last,
        total: last,
      });

      const original = yield* record([...messages, charge], { tool });
      yield* usageCounter.countStale;

      const costOf = (session: typeof SessionId.Type) =>
        reader
          .client("PromptTotals", { session })
          .pipe(Effect.map((totals) => totals.at(-1)?.cost?.known));

      const cost = yield* costOf(original.id);
      assert(cost !== undefined && cost > 0);

      const second = yield* record(
        messages.map((row) => row.replace("T10:", "T11:")),
        { tool, from: original },
      );

      const previous = yield* record([start], { tool });

      const third = yield* record(
        messages.map((row) => row.replace("T10:", "T12:")),
        { tool, from: second, native: previous.native },
      );

      yield* usageCounter.countStale;
      assert.match(yield* listed(reader.client), [{ session: third.id }]);
      assert.equal(yield* costOf(third.id), cost);
    }),
  ),
);

test(
  "a late middle Codex copy connects the original to its latest copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const tool = "codex";
      const first = yield* record(turns(1), { tool });
      const middle = { native: randomUUID() };

      const last = yield* record(
        turns(1).map((row) => row.replace("T10:", "T12:")),
        { tool, from: middle },
      );

      assert.deepEqual(yield* listed(reader.client), bySession([alone(first.id), alone(last.id)]));
      yield* record(
        turns(1).map((row) => row.replace("T10:", "T11:")),
        { tool, from: first, native: middle.native },
      );
      assert.match(yield* listed(reader.client), [{ session: last.id }]);
    }),
  ),
);

test(
  "linking a folder to a different project separates full Codex copies",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, editor, machineId, otherProject, copyFinder } = yield* recordings;
      const tool = "codex";
      const first = yield* record(turns(1), { tool, startedIn: "/orchard" });

      const last = yield* record(
        turns(1).map((row) => row.replace("T10:", "T12:")),
        { tool, from: first },
      );

      assert.match(yield* listed(reader.client), [{ session: last.id }]);
      yield* execute(editor.client, {
        _tag: "AddReference",
        projectId: otherProject,
        commandId: randomUUID(),
        linkId: randomUUID(),
        target: { _tag: "Folder", machineId, path: "/orchard" },
        label: "Folder",
        purpose: "Work",
      });
      yield* copyFinder.findCopies;
      assert.deepEqual(yield* listed(reader.client), bySession([alone(first.id), alone(last.id)]));
    }),
  ),
);

test(
  "identical Codex forks group when their longer source arrives last",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const tool = "codex";
      const from = { native: randomUUID() };

      const first = yield* record(
        turns(1).map((row) => row.replace("T10:", "T11:")),
        { tool, from },
      );

      const last = yield* record(
        turns(1).map((row) => row.replace("T10:", "T12:")),
        { tool, from },
      );

      assert.deepEqual(yield* listed(reader.client), bySession([alone(first.id), alone(last.id)]));
      const source = yield* record(turns(2), { tool, native: from.native });
      assert.deepEqual(
        (yield* listed(reader.client)).map((row) => row.session),
        [source.id, last.id].toSorted(),
      );
    }),
  ),
);

test(
  "an undated Codex source does not prevent its forks from grouping",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record } = yield* recordings;
      const tool = "codex";
      const from = yield* record([header], { tool });
      yield* record(turns(1), { tool, from });

      const latest = yield* record(
        turns(1).map((row) => row.replace("T10:", "T11:")),
        { tool, from },
      );

      assert.deepEqual(
        (yield* listed(reader.client)).map((row) => row.session),
        [from.id, latest.id].toSorted(),
      );
    }),
  ),
);

test(
  "a retimed Codex copy keeps subagents and their usage under the original prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, record, usageCounter } = yield* recordings;
      const tool = "codex";

      const messages = [
        start,
        line({ ...common, at: time(1), kind: "user", body: "Check the pump" }),
        reply(2, "Done"),
        line({ ...common, at: time(3), kind: "user", body: "Check the valve" }),
        reply(8, "Done"),
      ];

      const original = yield* record(messages, { tool });

      const run = (parent: Recorded, minute: number, output: number) => {
        const last = { input: 400, output, cached: 0, reasoning: 0 };
        const at = time(minute);

        return record(
          [
            line({ ...common, at, kind: "session", body: folder }),
            line({
              ...common,
              at,
              kind: "usage",
              model: "gpt-5",
              turn: randomUUID(),
              request: null,
              last,
              total: last,
            }),
          ],
          { tool, parent },
        );
      };

      const helper = yield* run(original, 4, 100);
      const nested = yield* run(helper, 5, 50);

      const { id: session } = yield* record(
        messages.map((row) => row.replace("T10:", "T11:")),
        { tool, from: original },
      );

      yield* usageCounter.countStale;
      const { prompts } = yield* reader.client("Timeline", { session, order: "time" });
      assert.deepEqual(
        prompts.map(({ tokens }) => tokens?.output ?? 0),
        [0, 150],
      );
      const steps = yield* reader.client("PromptSteps", { session, at: 3 });
      assert.match(steps.runs, [
        { session, end: 300_000 },
        { session: helper.id, parent: 0, start: 60_000 },
        { session: nested.id, parent: 1, start: 120_000 },
      ]);
    }),
  ),
);

const copiesInSeparateProjects = Effect.gen(function* () {
  const hub = yield* recordings;
  const { editor, machineId, record, otherProject } = hub;

  const link = (projectId: string, path: string) =>
    execute(editor.client, {
      _tag: "AddReference",
      projectId,
      commandId: randomUUID(),
      linkId: randomUUID(),
      target: { _tag: "Folder", machineId, path },
      label: "Folder",
      purpose: "Work",
    });

  yield* link(otherProject, "/orchard");
  const tool = "codex";
  const original = yield* record(turns(1), { tool, startedIn: "/orchard/trees" });

  const copy = yield* record(
    turns(1).map((row) => row.replace("T10:", "T11:")),
    { tool, from: original },
  );

  return { ...hub, link, original, copy };
});

test(
  "linking the original's folder to its fork's project groups full Codex copies",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, link, original, copy, copyFinder } = yield* copiesInSeparateProjects;
      assert.deepEqual(
        yield* listed(reader.client),
        bySession([alone(original.id), alone(copy.id)]),
      );
      yield* link(project, "/orchard/trees");
      yield* copyFinder.findCopies;
      assert.match(yield* listed(reader.client), [{ session: copy.id }]);
    }),
  ),
);

test(
  "deleting the project shared by Codex copies restores each session to its own project list",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        reader,
        rpc,
        owner,
        project,
        otherProject,
        original,
        copy,
        copyFinder,
        create,
        editor,
      } = yield* copiesInSeparateProjects;

      const projectId = randomUUID();
      yield* create(projectId, editor.client, "remote:example.test/garden");

      const move = (session: typeof SessionId.Type, from: string) =>
        rpc(owner, { _tag: "Move", session, from, project: projectId });

      assert.equal((yield* move(original.id, otherProject)).outcome, "Success");
      assert.equal((yield* move(copy.id, project)).outcome, "Success");
      yield* copyFinder.findCopies;
      assert.match(yield* listed(reader.client), [{ session: copy.id }]);

      const deletion = { _tag: "Delete", projectId, revision: 2, commandId: randomUUID() };
      assert.equal((yield* rpc(owner, deletion)).outcome, "Success");
      yield* copyFinder.findCopies;

      const inProject = (id: string) => reader.client("Sessions", { projects: [id] });
      assert.match((yield* inProject(otherProject)).sessions, [{ session: original.id }]);
      assert.match((yield* inProject(project)).sessions, [{ session: copy.id }]);
    }),
  ),
);

test(
  "moving the first Codex session in a chain of copies into their project groups them all",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, rpc, owner, record, project, otherProject, original, copy, copyFinder } =
        yield* copiesInSeparateProjects;

      const latest = yield* record(
        turns(1).map((row) => row.replace("T10:", "T12:")),
        { tool: "codex", from: copy },
      );

      assert.equal((yield* listed(reader.client)).length, 2);
      const move = { _tag: "Move", session: original.id, from: otherProject, project };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      yield* copyFinder.findCopies;
      assert.match(yield* listed(reader.client), [{ session: latest.id }]);
    }),
  ),
);

test(
  "a growing Codex source is compared from where it left off, so its separate forks aren't compared again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, upload, database } = yield* recordings;
      const tool = "codex";
      const source = yield* record(turns(1), { tool });
      yield* record([...turns(1), reply(9, "A different answer")], { tool, from: source });

      yield* upload(turn(2), {
        tool,
        native: source.native,
        after: source.position,
        target: turns(2).length,
      });

      const waiting = yield* SqlClient.SqlClient.use(
        (sql) => sql`select compared_events as compared from history_sessions
          where session=${source.id}`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(waiting, [{ compared: turns(1).length }]);
    }),
  ),
);
