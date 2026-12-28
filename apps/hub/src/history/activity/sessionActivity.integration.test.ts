import { randomUUID } from "node:crypto";

import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { HistoryTool, NativeSessionId } from "@fleetfrog/protocol/domain/history";
import transcripts from "@fleetfrog/protocol/domain/history.recorded.json" with { type: "json" };
import { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";
import recorded from "@fleetfrog/protocol/domain/sessionActivity.recorded.json" with { type: "json" };
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../../persistence/testDatabase.ts";
import { sentFromThread } from "../apps/testT3Prompts.ts";
import { lockHistory } from "../lockHistory.ts";
import { hubSessionId } from "../recordingId.ts";
import { claudeResponse, common, header, line, origin, setup, usageRead } from "../testHistory.ts";

import type { ToolFailure } from "@fleetfrog/protocol/domain/history";

const at = "2026-09-01T10:00:00.000Z";
const summary = "This session continues an earlier one";
const said = (kind: "user" | "assistant", body: string) => line({ ...common, at, kind, body });

const shell = (call: string, output: string, time = at) => [
  line({ ...common, at: time, kind: "call", call, name: "shell", body: "{}" }),
  line({ ...common, at: time, kind: "result", call, body: output }),
];

const pieces = [
  header,
  said("user", "Fill the pond."),
  ...shell("pump", "The pump is offline."),
  ...shell("valve", "Exit code 1\nis what the manual says."),
  ...shell("hose", "Exit code 3\nleaking"),
  ...shell("tap", "Exit code 4\nstuck"),
  said("user", summary),
  said("assistant", "The pond is full."),
];

const [pump, valve, hose, tap, compaction] = [2, 4, 6, 8, 10];

const work = [
  { kind: "turn", key: "turn-1", event: 1, outcome: "finished" },
  { kind: "tool", key: "pump", event: pump, turn: "turn-1", outcome: "timed-out" },
  { kind: "tool", key: "hose", event: hose, outcome: "failed", exitCode: 3 },
  { kind: "tool", key: "tap", event: tap },
  { kind: "compaction", key: "one", event: compaction, before: 180_000, after: 9000 },
] satisfies Array.NonEmptyArray<SessionActivity>;

const uploaded = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, claude, position, reader, database } = hub;
  const start = { ...claude, position, target: pieces.length, pieces };
  const saved = yield* history.append(machineId, start);
  assert(saved._tag === "Position");

  const session = hubSessionId("claude-code", {
    session: NativeSessionId.make(claude.session),
    subagent: null,
  });

  const recording = { ...claude, transcript: saved.position };

  const conversation = reader
    .client("Conversation", { session, from: 0 })
    .pipe(Effect.map(({ entries }) => entries));

  const failures = conversation.pipe(
    Effect.map((entries) =>
      entries.flatMap((entry) => (entry.kind === "call" ? [entry.failure] : [])),
    ),
  );

  const stored = SqlClient.SqlClient.use(
    (sql) => sql`select kind,key,event from history_activity order by kind,key`,
  ).pipe(Effect.provide(database));

  return { ...hub, start, session, recording, conversation, failures, stored };
});

const [half, whole, elsewhere] = ["1".repeat(32), "2".repeat(32), "3".repeat(32)] as const;
const leaking = { outcome: "failed", exitCode: 3 } as const;
const stuck = { outcome: "failed", exitCode: 4 } as const;
const recordedLeaking = { ...leaking, recorded: true } as const;
const timedOut = { outcome: "timed-out", exitCode: null, recorded: true } as const;
const guessed: (ToolFailure | null)[] = [null, { outcome: "failed", exitCode: 1 }, leaking, stuck];
const known: (ToolFailure | null)[] = [timedOut, null, recordedLeaking, stuck];

test(
  "failed calls and compactions come from what the agent recorded, and from the output where it recorded nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, reader, session, conversation, failures } =
        yield* uploaded;

      assert.deepEqual(yield* failures, guessed);

      const saved = yield* history.activity(machineId, {
        ...recording,
        rows: work,
        chain: whole,
      });

      assert.deepEqual(saved, {
        _tag: "Position",
        position: { reader: 1, events: pieces.length, rows: 5, chain: whole },
      });
      assert.deepEqual(yield* failures, known);

      const tokens = { before: 180_000, after: 9000 };

      assert.deepEqual(
        (yield* conversation).find(({ ordinal }) => ordinal === compaction),
        { kind: "compaction", ordinal: compaction, at, ...tokens, hasSummary: true },
      );

      const { runs } = yield* reader.client("PromptSteps", { session, at: 1 });

      assert.match(
        runs[0].steps.filter(({ kind }) => kind !== "reply"),
        [
          { ordinal: pump, failure: timedOut },
          { ordinal: valve, failure: null },
          { ordinal: hose, failure: recordedLeaking },
          { ordinal: tap, failure: stuck },
          { kind: "compaction", ordinal: compaction, start: 0, end: 0, ...tokens },
        ],
      );

      const { events } = yield* reader.client("Session", { session });
      assert.match(events[pump], { failure: timedOut });
      assert.equal(events[valve]?.failure, undefined);
      assert.match(events[hose], { failure: recordedLeaking });
      assert.deepEqual(events[tap]?.failure, stuck);
      assert.deepEqual(events[compaction]?.compaction, tokens);
    }),
  ),
);

test(
  "a compaction's summary doesn't count as a prompt or name the session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, position, describer, reader } = yield* uploaded;
      const recording = { session: NativeSessionId.make(randomUUID()), subagent: null };
      const key = { ...claude, ...recording };
      const session = hubSessionId("claude-code", recording);

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 2,
        pieces: [header, said("user", summary)],
      });

      assert(saved._tag === "Position");
      yield* describer.describeUnread;
      const outline = reader.client("Outline", { session });
      assert.match(yield* outline, { session: { title: summary }, prompts: [{ ordinal: 1 }] });

      const rows = [{ kind: "compaction", key: "one", event: 1 }] as const;
      yield* history.activity(machineId, { ...key, transcript: saved.position, rows });

      const more = yield* history.append(machineId, {
        ...key,
        position: saved.position,
        target: 3,
        pieces: [said("user", "Drain the pond.")],
      });

      assert.equal(more._tag, "Position");
      yield* describer.describeUnread;

      assert.match(yield* outline, {
        session: { title: "Drain the pond" },
        prompts: [{ ordinal: 2 }],
      });
      assert.equal((yield* reader.client("PromptTotals", { session })).length, 1);
    }),
  ),
);

test(
  "a compaction the transcript names isn't a prompt, even when the hub has no activity for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, describer, reader } = yield* setup;
      const { session } = key;
      const continued = line({ ...common, at, kind: "compaction", body: summary });

      yield* history.append(machineId, {
        ...key,
        position,
        target: 5,
        pieces: [
          header,
          continued,
          said("user", "Fill the pond."),
          continued,
          said("assistant", "The pond is full."),
        ],
      });
      yield* describer.describeUnread;

      assert.match(yield* reader.client("Outline", { session }), {
        session: { title: "Fill the pond" },
        prompts: [{ ordinal: 2 }],
      });
      assert.match((yield* reader.client("Sessions", {})).sessions, [{ prompts: 1 }]);

      const { entries } = yield* reader.client("Conversation", { session, from: 0 });
      const compacted = { kind: "compaction", at, hasSummary: true } as const;
      assert.deepEqual(entries.slice(0, 1), [{ ...compacted, ordinal: 1 }]);
      assert.deepEqual(entries.slice(2, 3), [{ ...compacted, ordinal: 3 }]);

      const { runs } = yield* reader.client("PromptSteps", { session, at: 2 });
      assert.match(runs[0].steps, [{ kind: "compaction", ordinal: 3 }, { kind: "reply" }]);

      const search = { text: "continues an earlier" };
      assert.equal((yield* reader.client("Search", search)).hits.length, 2);
      assert.deepEqual((yield* reader.client("Search", { ...search, saidBy: "person" })).hits, []);
    }),
  ),
);

test(
  "a compaction counts as work, and activity doesn't change when a session was last active",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, describer, reader } = yield* setup;
      const time = (minute: number) => `2026-09-01T10:0${minute}:00.000Z`;

      const events = [
        header,
        line({ ...common, at: time(0), kind: "user", body: "Fill the pond." }),
        ...shell("pump", "The pump is offline.", time(1)),
        line({ ...common, at: time(2), kind: "assistant", body: "Checking the hose." }),
        line({ ...common, at: time(4), kind: "user", body: summary }),
        line({ ...common, at: time(5), kind: "assistant", body: "The pond is full." }),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: events.length,
        pieces: events,
      });

      assert(saved._tag === "Position");
      yield* describer.describeUnread;

      const listed = reader
        .client("Sessions", {})
        .pipe(
          Effect.map(({ sessions }) =>
            sessions.map(({ worked, activeAt }) => ({ worked, activeAt })),
          ),
        );

      const send = { ...key, transcript: saved.position };
      const minutes = (count: number) => [{ worked: count * 60_000, activeAt: time(5) }];
      assert.deepEqual(yield* listed, minutes(3));

      const rows = [{ kind: "tool", key: "pump", event: 2, until: time(8) }] as const;
      const first = yield* history.activity(machineId, { ...send, rows });
      assert(first._tag === "Position");
      yield* describer.describeUnread;
      assert.deepEqual(yield* listed, minutes(3));

      yield* history.activity(machineId, {
        ...send,
        from: first.position,
        rows: [{ kind: "compaction", key: "one", event: 5 }],
        chain: "b".repeat(32),
      });
      yield* describer.describeUnread;
      assert.deepEqual(yield* listed, minutes(5));
    }),
  ),
);

test(
  "a session's activity resumes where the hub's copy ends, and a retried request changes nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, failures, stored } = yield* uploaded;
      const [first, ...rest] = Array.chunksOf(work, 2);
      assert(first);
      const send = { ...recording, rows: first, chain: half, events: 0 };

      const reached = {
        _tag: "Position",
        position: { reader: 1, events: 0, rows: 2, chain: half },
      } as const;

      assert.deepEqual(yield* history.activity(machineId, send), reached);
      assert.deepEqual(yield* history.activity(machineId, send), reached);
      assert.equal((yield* stored).length, first.length);
      assert.deepEqual(yield* failures, [timedOut, ...guessed.slice(1)]);

      const later = { ...recording, from: reached.position, rows: rest.flat(), chain: whole };

      const end = {
        _tag: "Position",
        position: { reader: 1, events: pieces.length, rows: 5, chain: whole },
      } as const;

      assert.deepEqual(yield* history.activity(machineId, later), end);
      assert.deepEqual(yield* history.activity(machineId, later), end);
      assert.deepEqual(yield* failures, known);
      assert.equal((yield* stored).length, work.length);

      const lost = { ...later, from: { ...reached.position, chain: elsewhere } };
      assert.deepEqual(yield* history.activity(machineId, lost), end);

      assert.deepEqual(
        yield* history.activity(machineId, {
          ...later,
          transcript: { ...recording.transcript, chain: elsewhere },
        }),
        { _tag: "Held" },
      );
    }),
  ),
);

test(
  "an outcome recorded after its result was covered changes the session's outline",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, reader, session, failures } = yield* uploaded;

      const version = reader
        .client("Outline", { session })
        .pipe(Effect.map(({ activityVersion }) => activityVersion));

      const saved = yield* history.activity(machineId, { ...recording, rows: work, chain: whole });
      assert(saved._tag === "Position");
      const before = yield* version;

      const rows = [{ kind: "tool", key: "tap", event: tap, outcome: "cancelled" }] as const;
      const late = { ...recording, from: saved.position, rows, chain: elsewhere };
      yield* history.activity(machineId, late);

      assert.match((yield* failures)[3], { outcome: "cancelled" });
      assert.notEqual(yield* version, before);
    }),
  ),
);

test(
  "a subagent's activity changes the outline of the session that started it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, reader, session, position } = yield* uploaded;
      const helper = { ...claude, subagent: "a1b2c3" };

      const saved = yield* history.append(machineId, {
        ...helper,
        position,
        target: 3,
        pieces: [header, ...shell("rake", "Exit code 1\nis what the manual says.")],
        origin: { ...origin, parent: claude.session },
      });

      assert(saved._tag === "Position");

      const version = reader
        .client("Outline", { session })
        .pipe(Effect.map(({ activityVersion }) => activityVersion));

      const before = yield* version;
      yield* history.activity(machineId, { ...helper, transcript: saved.position, rows: [] });
      assert.notEqual(yield* version, before);
    }),
  ),
);

test(
  "a newer reader replaces what an older one recorded, and an older one changes nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, stored, failures } = yield* uploaded;
      const newer = { reader: 2, events: 0, rows: 0, chain: "" };
      const rows = work.slice(0, 2);
      yield* history.activity(machineId, { ...recording, rows: work });

      const partial = { ...recording, from: newer, rows, events: 0 };
      const saved = yield* history.activity(machineId, partial);
      assert.deepEqual(yield* history.activity(machineId, partial), saved);
      assert.equal((yield* stored).length, work.length);
      assert.deepEqual((yield* failures)[2], recordedLeaking);

      const current = yield* history.activity(machineId, { ...recording, from: newer, rows });
      assert.equal((yield* stored).length, rows.length);

      assert.deepEqual(yield* history.activity(machineId, { ...recording, rows: work }), current);
      assert.equal((yield* stored).length, rows.length);
    }),
  ),
);

test(
  "a partial reread updates matching outcomes but keeps earlier successes and failures until it finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, recording, failures, reader, usageCounter } =
        yield* uploaded;

      const extra = claudeResponse("reply", at, 5);

      const appended = yield* history.append(machineId, {
        ...claude,
        position: recording.transcript,
        target: pieces.length + 1,
        pieces: [extra],
      });

      assert(appended._tag === "Position");
      const log = { ...recording, transcript: appended.position };

      const totals = Effect.gen(function* () {
        yield* usageCounter.countStale;

        return (yield* reader.client("Usage", {
          ...usageRead,
          from: "2026-09-01",
          to: "2026-09-02",
        })).total;
      });

      yield* history.activity(machineId, { ...log, rows: work });
      const before = yield* totals;
      assert.match(before, { output: 5 });
      const cancelled = { kind: "tool", key: "pump", event: pump, outcome: "cancelled" } as const;
      const partial = { ...log, rows: [cancelled], events: 3, chain: half };
      const saved = yield* history.activity(machineId, partial);
      assert(saved._tag === "Position");
      assert.deepEqual(yield* history.activity(machineId, partial), saved);
      assert.match((yield* failures)[0], { outcome: "cancelled", recorded: true });
      assert.deepEqual((yield* failures).slice(1), known.slice(1));
      assert.deepEqual(yield* totals, before);

      yield* history.activity(machineId, {
        ...log,
        from: saved.position,
        rows: [work[0]],
        chain: whole,
      });
      assert.deepEqual((yield* failures).slice(1), [null, null, null]);
      assert.deepEqual(yield* totals, before);
    }),
  ),
);

test(
  "activity sent again from the start replaces everything sent before",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, failures, stored } = yield* uploaded;
      yield* history.activity(machineId, { ...recording, rows: work });

      const rows = work.filter(({ key }) => key !== "pump");
      yield* history.activity(machineId, { ...recording, rows, chain: half });

      assert.deepEqual(yield* failures, [null, null, recordedLeaking, stuck]);
      assert.equal((yield* stored).length, rows.length);
    }),
  ),
);

test(
  "activity stays stored but unused when a new transcript changes one of its calls",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, start, conversation, failures, stored } =
        yield* uploaded;

      const isCompacted = conversation.pipe(
        Effect.map((entries) => entries.some(({ kind }) => kind === "compaction")),
      );

      const blocked = { kind: "tool", key: "valve", event: valve, outcome: "failed" } as const;
      yield* history.activity(machineId, { ...recording, rows: [...work, blocked] });
      const drained = line({ ...common, kind: "call", call: "pump", name: "shell", body: "drain" });
      const rewritten = pieces.map((piece, event) => (event === pump ? drained : piece));

      const again = yield* history.append(machineId, {
        ...start,
        target: rewritten.length,
        pieces: rewritten,
      });

      assert(again._tag === "Position");
      assert.equal((yield* stored).length, work.length + 1);
      assert.deepEqual(yield* failures, guessed);
      assert(!(yield* isCompacted));

      const rows = work.filter(({ key }) => key !== "pump");
      yield* history.activity(machineId, { ...recording, transcript: again.position, rows });
      assert.deepEqual(yield* failures, [null, null, recordedLeaking, stuck]);
      assert(yield* isCompacted);
      assert.equal((yield* stored).length, rows.length);
    }),
  ),
);

test(
  "purging a session deletes its activity and refuses more",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, recording, owner, rpc, session, stored } = yield* uploaded;
      yield* history.activity(machineId, { ...recording, rows: work });

      const purge = yield* rpc(owner, { _tag: "Purge", session, otherCopies: 0 });
      assert.equal(purge.outcome, "Success");
      assert.deepEqual(yield* stored, []);

      assert.deepEqual(yield* history.activity(machineId, { ...recording, rows: work }), {
        _tag: "Held",
      });
      assert.deepEqual(yield* stored, []);
    }),
  ),
);

test(
  "turning an agent's sessions off refuses its activity and keeps what's stored",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, recording, failures } = yield* uploaded;
      yield* history.activity(machineId, { ...recording, rows: work });
      const collection = { machineId, tool: "claude-code" } as const;
      yield* machines.setSessionCollection({ ...collection, enabled: false });

      assert.deepEqual(yield* history.activity(machineId, { ...recording, rows: work }), {
        _tag: "Denied",
      });
      assert.deepEqual(yield* failures, known);
    }),
  ),
);

test(
  "the hub keeps everything each coding agent's sessions record",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, stored } = yield* setup.pipe(
        Effect.map((hub) => ({
          ...hub,
          stored: SqlClient.SqlClient.use(
            (sql) => sql`select kind,key from history_activity order by kind,key`,
          ).pipe(Effect.provide(hub.database)),
        })),
      );

      const recordedBy = yield* Schema.decodeUnknownEffect(
        Schema.Record(HistoryTool, Schema.NonEmptyArray(SessionActivity)),
      )(recorded);

      const facts = new Set<string>();

      for (const tool of HistoryTool.literals) {
        const recording = { ...key, tool, session: randomUUID() };
        const start = { ...recording, position, target: 1, pieces: [header] };
        const saved = yield* history.append(machineId, start);
        assert(saved._tag === "Position");
        const rows = recordedBy[tool];
        const sent = { ...recording, transcript: saved.position, rows };
        assert.equal((yield* history.activity(machineId, sent))._tag, "Position");

        for (const { kind, key: id } of rows) {
          facts.add(`${tool} ${kind} ${id}`);
        }
      }

      assert.equal((yield* stored).length, facts.size);
    }),
  ),
);

test(
  "parallel Pi calls keep their own durations without changing the run time or usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;

      const session = hubSessionId("pi", {
        session: NativeSessionId.make(key.session),
        subagent: null,
      });

      const recording = { ...key, tool: "pi" as const };
      const events = transcripts.pi.map((event) => line(event));

      const saved = yield* history.append(machineId, {
        ...recording,
        position,
        target: events.length,
        pieces: events,
      });

      assert(saved._tag === "Position");
      const before = yield* reader.client("PromptTotals", { session });
      const read = reader.client("PromptSteps", { session, at: 26 });
      const opening = yield* read;
      const rows = yield* Schema.decodeUnknownEffect(Schema.Array(SessionActivity))(recorded.pi);

      const described = yield* history.activity(machineId, {
        ...recording,
        transcript: saved.position,
        rows,
      });

      assert.equal(described._tag, "Position");
      const measured = yield* read;
      assert.deepEqual(yield* reader.client("PromptTotals", { session }), before);
      assert.equal(measured.runs[0].end, opening.runs[0].end);
      assert.match(
        measured.runs[0].steps.filter((step) => step.kind === "tool"),
        [
          { start: 7, end: 425, failure: null },
          { start: 7, end: 1024, failure: { outcome: "timed-out" } },
        ],
      );
    }),
  ),
);

const matchedDelegation = Effect.gen(function* () {
  const { history, machineId, key, claude, position, describer, reader, database } = yield* setup;

  const task = "Inspect the north orchard's water supply and find the blocked sprinkler.";

  const requests = [
    header,
    line({ ...common, kind: "user", at: "2026-09-01T09:59:00.000Z", body: "Check the garden" }),
    line({
      ...common,
      kind: "call",
      at,
      name: "delegate_task",
      call: "inspect",
      body: JSON.stringify({ task }),
    }),
    line({ ...common, kind: "result", at, call: "inspect", body: "No action taken" }),
  ];

  const saved = yield* history.append(machineId, {
    ...claude,
    position,
    target: requests.length,
    pieces: requests,
  });

  assert(saved._tag === "Position");

  yield* history.append(machineId, {
    ...key,
    position,
    target: 2,
    pieces: [
      header,
      line({
        ...common,
        kind: "user",
        at: "2026-09-01T10:01:00.000Z",
        body: sentFromThread("orchard", task),
      }),
    ],
  });

  const starter = () =>
    reader
      .client("Outline", { session: key.session })
      .pipe(Effect.map(({ session }) => session.startedBy));

  yield* describer.describeUnread;
  const linked = yield* starter();
  assert(linked?.session);

  const denial = history.activity(machineId, {
    ...claude,
    transcript: saved.position,
    rows: [{ kind: "tool", event: 2, key: "inspect", outcome: "denied" }],
  });

  return {
    session: linked.session,
    starter,
    denial,
    database,
    history,
    machineId,
    requests,
    claude,
    reader,
    describer,
    transcript: saved.position,
  };
});

test(
  "a late denial waits for the describer and withdraws the match without losing working time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { session, starter, denial, database, requests, reader, describer } =
        yield* matchedDelegation;

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          const [{ owner }] =
            yield* sql`select owner from history_sessions where session=${session}`.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ owner: UserId })])),
              ),
            );

          yield* overlapWrites(
            lockHistory(owner),
            denial,
            Effect.gen(function* () {
              const [held] =
                yield* sql`select read_events from history_sessions where session=${session}`;

              assert.equal(held?.read_events, requests.length);
            }),
          );
        }),
      ).pipe(Effect.provide(database));

      yield* describer.describeUnread;
      assert.match(yield* starter(), { session: null });
      const { sessions } = yield* reader.client("Sessions", {});
      assert.equal(sessions.find((item) => item.session === session)?.worked, 60_000);
    }),
  ),
);

test(
  "a copied call cannot prove a send denied on the original session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { starter, denial, history, machineId, requests, claude, describer } =
        yield* matchedDelegation;

      yield* history.append(machineId, {
        ...claude,
        session: randomUUID(),
        position: { pieces: 0, chain: "" },
        target: requests.length,
        pieces: requests,
      });
      yield* describer.describeUnread;
      assert((yield* starter())?.session);
      yield* denial;
      yield* describer.describeUnread;
      assert.match(yield* starter(), { session: null });
    }),
  ),
);

test(
  "finishing an activity upgrade restores a match when it removes an old denial",
  liveEffect(() =>
    Effect.gen(function* () {
      const { session, starter, denial, history, machineId, claude, describer, transcript } =
        yield* matchedDelegation;

      yield* denial;
      const recording = { ...claude, transcript };

      const partial = yield* history.activity(machineId, {
        ...recording,
        from: { reader: 2, events: 0, rows: 0, chain: "" },
        events: 1,
        rows: [{ kind: "turn", key: "begin", event: 1 }],
      });

      assert(partial._tag === "Position");
      yield* describer.describeUnread;
      assert.match(yield* starter(), { session: null });
      yield* history.activity(machineId, {
        ...recording,
        from: partial.position,
        rows: [],
        chain: whole,
      });
      yield* describer.describeUnread;
      assert.match(yield* starter(), { session });
    }),
  ),
);

test(
  "a Pi fork links only to its available source and shows both an empty failure and an interrupted reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, owner, rpc, project } = yield* setup;
      const native = randomUUID();

      const id = (value: string) =>
        hubSessionId("pi", { session: NativeSessionId.make(value), subagent: null });

      const session = id(key.session);
      const source = id(native);
      const recording = { ...key, tool: "pi" as const };
      const entries = transcripts.pi.map((event) => line(event));

      const saved = yield* history.append(machineId, {
        ...recording,
        position,
        target: entries.length,
        pieces: entries,
        origin: { ...origin, forkedFrom: native },
      });

      assert(saved._tag === "Position");
      const read = reader.client("Outline", { session });
      assert(!("forkedFrom" in (yield* read)));
      yield* history.append(machineId, {
        ...recording,
        session: native,
        position,
        target: 2,
        pieces: [header, said("user", "The original")],
        origin: { ...origin, repository: null },
      });
      const rows = yield* Schema.decodeUnknownEffect(Schema.Array(SessionActivity))(recorded.pi);
      yield* history.activity(machineId, { ...recording, transcript: saved.position, rows });
      const outline = yield* read;
      assert.match(outline, { forkedFrom: { session: source } });
      assert.match(outline.prompts.slice(-2), [
        { ordinal: 35, replyOutcome: "failed" },
        { ordinal: 37, replyOutcome: "interrupted" },
      ]);
      assert.equal(outline.session.startedBy, null);

      const restrict = yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.equal(restrict.outcome, "Success");
      assert(!("forkedFrom" in (yield* read)));

      const restore = yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 3,
        projects: "all",
        historyRead: true,
        label: "Planner",
      });

      assert.equal(restore.outcome, "Success");
      assert.match(yield* read, { forkedFrom: { session: source } });
      yield* rpc(owner, { _tag: "Purge", session: source, otherCopies: 0 });
      assert(!("forkedFrom" in (yield* read)));
    }),
  ),
);

const forkOutline = Effect.fnUntraced(function* (
  hub: Effect.Success<typeof setup>,
  tool: HistoryTool,
  entries: readonly string[],
  rows: readonly SessionActivity[],
  version: 3 | 4 = 4,
) {
  const { history, machineId, key, position, reader } = hub;
  const source = randomUUID();

  const id = (native: string) =>
    hubSessionId(tool, { session: NativeSessionId.make(native), subagent: null });

  const recording = { ...key, tool, session: randomUUID() };
  yield* history.append(machineId, {
    ...recording,
    session: source,
    position,
    target: 2,
    pieces: [header, said("user", "The original")],
  });

  const saved = yield* history.append(machineId, {
    ...recording,
    position,
    target: entries.length,
    pieces: entries,
    origin: { ...origin, forkedFrom: source },
  });

  assert(saved._tag === "Position");

  const activity = yield* history.activity(machineId, {
    ...recording,
    transcript: saved.position,
    rows,
    from: { reader: version, events: 0, rows: 0, chain: "" },
  });

  assert(activity._tag === "Position");
  const outline = yield* reader.client("Outline", { session: id(recording.session) });
  assert.equal(outline.forkedFrom?.session, id(source));

  return outline.prompts;
});

test(
  "the outline marks only prompts with a recorded failed or interrupted reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const activity = yield* Schema.decodeUnknownEffect(
        Schema.Record(HistoryTool, Schema.NonEmptyArray(SessionActivity)),
      )(recorded);

      const older = yield* forkOutline(
        hub,
        "kimi-code",
        transcripts["kimi-code"].map(line),
        activity["kimi-code"],
        3,
      );

      assert.deepEqual(
        older.flatMap(({ replyOutcome }) => replyOutcome ?? []),
        ["interrupted"],
      );

      for (const tool of ["antigravity", "kimi-code", "opencode"] as const) {
        const prompts = yield* forkOutline(hub, tool, transcripts[tool].map(line), activity[tool]);

        const marked = Object.fromEntries(
          prompts.flatMap(({ ordinal, replyOutcome }) =>
            replyOutcome ? [[ordinal, replyOutcome]] : [],
          ),
        );

        assert.deepEqual(
          marked,
          (
            {
              antigravity: { 39: "failed" },
              "kimi-code": { 46: "interrupted", 52: "failed" },
              opencode: { 31: "failed", 32: "interrupted", 36: "interrupted" },
            } as const
          )[tool],
        );
      }
    }),
  ),
);

test(
  "a Codex turn outcome belongs to the last prompt in that turn, even when the turn began on a notice",
  liveEffect(() =>
    Effect.gen(function* () {
      const event = (turn: string | null, body?: string, time = at) =>
        line(
          body
            ? { ...common, at: time, kind: "user", body, turn }
            : { ...common, at, kind: "notice", turn },
        );

      const prompts = yield* forkOutline(
        yield* setup,
        "codex",
        [
          header,
          event("a"),
          event("a", "Start"),
          event("a", "Steer"),
          event("b"),
          event("a", "Try again"),
          event("c"),
          event(null, "Continue"),
          event("d"),
          event(null, "Start again"),
          event("e", "Without a start marker", "2026-09-01T10:00:02.000Z"),
          event("e", "Later prompt", "2026-09-01T10:00:10.000Z"),
        ],
        [
          { kind: "turn", key: "a", event: 1, outcome: "interrupted" },
          { kind: "turn", key: "b", event: 4, outcome: "failed" },
          { kind: "turn", key: "c", event: 6, outcome: "finished" },
          { kind: "turn", key: "d", event: 8, outcome: "interrupted", until: at },
          {
            kind: "turn",
            key: "e",
            at: "2026-09-01T10:00:01.000Z",
            until: "2026-09-01T10:00:05.000Z",
            outcome: "failed",
          },
        ],
      );

      assert.deepEqual(
        prompts.map((prompt) => prompt.replyOutcome),
        [undefined, "interrupted", "failed", undefined, "interrupted", "failed", undefined],
      );
    }),
  ),
);

test(
  "a tool error or a fork boundary doesn't mark the reply as failed",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const entries = [
        header,
        ...["Check", "Retry", "Resume", "Continue"].map((text) => said("user", text)),
      ];

      for (const tool of ["claude-code", "deepseek", "zcode"] as const) {
        const rows: SessionActivity[] = [
          { kind: "turn", key: "1", event: 1, outcome: "failed", error: "model_error" },
          { kind: "turn", key: "2", event: 2, outcome: "interrupted" },
          { kind: "tool", key: "3", event: 3, outcome: "failed" },
        ];

        if (tool === "deepseek") {
          rows.push(
            { kind: "turn", key: "4", event: 3, outcome: "failed", error: "forked" },
            { kind: "turn", key: "5", event: 4, outcome: "failed", error: "interrupted" },
          );
        }

        const prompts = yield* forkOutline(hub, tool, entries, rows);
        assert.deepEqual(
          prompts.map((prompt) => prompt.replyOutcome),
          ["failed", "interrupted", undefined, tool === "deepseek" ? "interrupted" : undefined],
        );
      }
    }),
  ),
);
