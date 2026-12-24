import { Effect, Fiber, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { currentOrdinal } from "@fleetfrog/protocol/domain/eventMoves";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { call, common, correction, header, line, setup } from "../testHistory.ts";

const said = (kind: "user" | "assistant" | "compaction", minute: number, body: string) =>
  line({ ...common, kind, at: `2026-06-03T10:0${minute}:00Z`, body });

const prompt = said("user", 1, "Prune the pears");
const reply = said("assistant", 2, "Pruned the pears");
const queued = said("user", 2, "And the plums");
const thanks = said("user", 3, "Thanks for pruning");
const work = [{ kind: "compaction", key: "one", event: 2 }] as const;
const unread = { reader: 0, events: 0, rows: 0, chain: "" };

const replaced = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position, reader } = hub;

  const upload = (pieces: readonly string[], target = pieces.length, from = position) =>
    history.append(machineId, { ...key, position: from, target, pieces }).pipe(
      Effect.map((stored) => {
        assert(stored._tag === "Position");

        return stored.position;
      }),
    );

  const inDatabase = <A, E>(change: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    change.pipe(Effect.provide(hub.database));

  const read = { session: key.session };

  return {
    ...hub,
    upload,
    inDatabase,
    bodies: reader
      .client("Session", read)
      .pipe(
        Effect.map(({ events }) =>
          events.map(({ event }) => ("body" in event ? event.body : event.kind)),
        ),
      ),
    outline: reader.client("Outline", read),
    staged: inDatabase(
      SqlClient.SqlClient.use(
        (sql) => sql`select 1 from history_replacements
          union all select 2 from history_replacement_events
          union all select 3 from history_replacement_parts`,
      ),
    ),
  };
});

test(
  "a link to an event finds it again after events are inserted before it, twice",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, outline, bodies, reader, key } = yield* replaced;

      const find = Effect.fnUntraced(function* (text: string) {
        const [hit] = (yield* reader.client("Search", { text })).hits;
        assert(hit);

        return hit;
      });

      const open = Effect.fnUntraced(function* ({
        ordinal,
        numbering = 0,
      }: Pick<Effect.Success<ReturnType<typeof find>>, "ordinal" | "numbering">) {
        return (yield* bodies)[currentOrdinal((yield* outline).moves, numbering, ordinal)];
      });

      yield* upload([header, prompt, reply, thanks]);
      const original = yield* find("Thanks for");
      assert.match(original, { ordinal: 3, numbering: 0 });

      yield* upload([header, prompt, reply, queued, thanks]);
      const second = yield* find("Thanks for");
      assert.match(second, { ordinal: 4, numbering: 1 });

      yield* upload([header, prompt, queued, reply, queued, thanks]);
      assert.match(yield* find("Thanks for"), { ordinal: 5, numbering: 2 });
      assert.equal((yield* outline).session.numbering, 2);
      assert.match((yield* reader.client("Sessions", { text: "Thanks for" })).sessions, [
        { session: key.session, numbering: 2, match: { ordinal: 5 } },
      ]);

      for (const link of [original, second, { ordinal: 5, numbering: 2 }]) {
        assert.equal(yield* open(link), "Thanks for pruning");
      }

      assert.equal(yield* open({ ordinal: 1 }), "Prune the pears");
    }),
  ),
);

test(
  "a link to a compaction summary finds it again when its text was redacted differently",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, outline, bodies } = yield* replaced;
      const summary = said("compaction", 4, "The key for the shed is [redacted private key]");
      yield* upload([header, prompt, said("user", 4, "[redacted private key]"), thanks]);
      yield* upload([header, prompt, queued, summary, thanks]);

      assert.equal(
        (yield* bodies)[currentOrdinal((yield* outline).moves, 0, 2)],
        "The key for the shed is [redacted private key]",
      );
    }),
  ),
);

test(
  "tool calls are counted again at their new places once a transcript is replaced",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, inDatabase, callPreparer } = yield* replaced;

      const counted = inDatabase(
        SqlClient.SqlClient.use(
          (sql) => sql`select c.ordinal,s.calls_prepared from history_tool_calls c
            join retained_history_sessions s using(owner,session)`,
        ),
      );

      yield* upload([header, prompt, call]);
      yield* callPreparer.prepareStale;
      assert.deepEqual(yield* counted, [{ ordinal: 2, calls_prepared: true }]);

      yield* upload([header, prompt, queued, call]);
      assert.deepEqual(yield* counted, [{ ordinal: 2, calls_prepared: false }]);

      yield* callPreparer.prepareStale;
      assert.deepEqual(yield* counted, [{ ordinal: 3, calls_prepared: true }]);
    }),
  ),
);

const failing = line({ ...common, kind: "result", call: "one", body: "Exit code 3" });
const wrong = { kind: "tool", key: "one", event: 2, outcome: "timed-out" } as const;

test(
  "a call's recorded outcome moves with it when its transcript is replaced, and is counted before the agent sends it again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, history, machineId, key, reader, callPreparer, inDatabase } = yield* replaced;

      const failures = reader
        .client("Session", { session: key.session })
        .pipe(
          Effect.map(({ events }) =>
            events.flatMap(({ ordinal, failure }) => (failure ? [[ordinal, failure.outcome]] : [])),
          ),
        );

      const transcript = yield* upload([header, prompt, call, reply]);
      yield* history.activity(machineId, { ...key, transcript, rows: [wrong] });
      assert.deepEqual(yield* failures, [[2, "timed-out"]]);

      const broken = failing.replace('"one"', '"two"');
      const added = call.replace('"one"', '"two"');
      yield* upload([header, prompt, added, broken, call, reply]);
      assert.deepEqual(yield* failures, [
        [2, "failed"],
        [4, "timed-out"],
      ]);

      yield* callPreparer.prepareStale;
      assert.deepEqual(
        yield* inDatabase(
          SqlClient.SqlClient.use((sql) => sql`select ordinal,outcome from history_tool_calls`),
        ),
        [
          { ordinal: 2, outcome: null },
          { ordinal: 4, outcome: "timed-out" },
        ],
      );

      assert.match(
        yield* history.positions(machineId, {
          version: 4,
          tool: "codex",
          sessions: [{ session: key.session, subagent: null }],
        }),
        { activity: [{ reader: 1, events: 2, rows: 1, chain: "" }] },
      );
    }),
  ),
);

test(
  "a replacement that made another call in the same place doesn't take over the old call's outcome",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, history, machineId, key, reader } = yield* replaced;
      const transcript = yield* upload([header, prompt, call]);
      yield* history.activity(machineId, { ...key, transcript, rows: [wrong] });
      yield* upload([header, prompt, call.replace("--revision=1", "--revision=2")]);

      const { events } = yield* reader.client("Session", { session: key.session });
      assert.deepEqual(
        events.map(({ failure }) => failure),
        [undefined, undefined, undefined],
      );
    }),
  ),
);

test(
  "a session read while its transcript is being replaced has the numbering of the events it returns",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader, key, inDatabase } = yield* replaced;
      yield* upload([header, prompt, reply]);

      const isWaiting = SqlClient.SqlClient.use(
        (sql) => sql`select 1 from pg_locks where not granted`,
      ).pipe(
        Effect.repeat({
          until: (waiting) => waiting.length > 0,
          schedule: Schedule.spaced("20 millis"),
        }),
      );

      const reading = yield* inDatabase(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          yield* sql`update history_sessions set moves='[[{"from":1,"by":1}]]'`;

          const read = yield* reader
            .client("Session", { session: key.session })
            .pipe(Effect.forkDetach);

          yield* isWaiting;

          return read;
        }).pipe((change) => SqlClient.SqlClient.use((sql) => sql.withTransaction(change))),
      );

      assert.equal((yield* Fiber.join(reading)).session.numbering, 1);
    }),
  ),
);

test(
  "a transcript sent again without new events keeps its links as they are",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, outline, bodies } = yield* replaced;
      yield* upload([header, prompt, reply]);
      yield* upload([header, prompt, said("assistant", 2, "Pruned them all")]);

      assert.deepEqual(yield* bodies, [
        "/private-path/backend",
        "Prune the pears",
        "Pruned them all",
      ]);
      assert.match(yield* outline, { moves: [], session: { numbering: 0 } });
    }),
  ),
);

test(
  "an interrupted resend continues where it stopped, and its activity waits for the whole transcript",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* replaced;
      const { history, machineId, key, upload, bodies, staged } = hub;
      const recording = { session: key.session, subagent: null };

      const positions = history.positions(machineId, {
        version: 4,
        tool: "codex",
        sessions: [recording],
      });

      const first = yield* upload([header, prompt, reply]);
      const described = { ...key, transcript: first, rows: work };
      assert.equal((yield* history.activity(machineId, described))._tag, "Position");

      const half = yield* upload([header, prompt], 5);
      assert.match(yield* positions, { positions: [half], activity: [unread] });
      assert.equal((yield* history.activity(machineId, described))._tag, "Unavailable");
      assert.equal((yield* bodies).length, 3);

      const start = reply.slice(0, 40);
      const middle = yield* upload([start], 5, half);
      assert.match(yield* positions, { positions: [middle] });

      const end = yield* upload([reply.slice(40), queued, thanks], 5, middle);
      assert.match(yield* positions, {
        positions: [end],
        activity: [{ reader: 1, events: 3, rows: 1, chain: "" }],
      });
      assert.deepEqual((yield* bodies).slice(2), [
        "Pruned the pears",
        "And the plums",
        "Thanks for pruning",
      ]);
      assert.deepEqual(yield* staged, []);
      const again = { ...described, transcript: end };
      assert.equal((yield* history.activity(machineId, again))._tag, "Position");
    }),
  ),
);

test(
  "a resend that starts again forgets what it sent before",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, bodies, staged } = yield* replaced;
      yield* upload([header, prompt, reply]);
      yield* upload([header, call, call, correction.slice(0, 20)], 5);
      yield* upload([header, prompt, reply, thanks]);

      assert.deepEqual((yield* bodies).slice(1), [
        "Prune the pears",
        "Pruned the pears",
        "Thanks for pruning",
      ]);
      assert.deepEqual(yield* staged, []);
    }),
  ),
);

test(
  "a complete transcript the hub stopped before saving is saved later",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, bodies, inDatabase, transcriptReplacer, staged } = yield* replaced;
      yield* upload([header, prompt]);
      yield* upload([header, prompt, reply], 4);
      yield* inDatabase(
        SqlClient.SqlClient.use((sql) => sql`update history_replacements set target=3`),
      );
      yield* transcriptReplacer.finishAndTidy;

      assert.equal((yield* bodies).at(-1), "Pruned the pears");
      assert.deepEqual(yield* staged, []);
    }),
  ),
);

test(
  "a resend that never finishes is removed, and the stored transcript stays",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* replaced;

      const { history, machineId, key, upload, bodies, inDatabase, transcriptReplacer, staged } =
        hub;

      const pause = (time: string) =>
        inDatabase(
          SqlClient.SqlClient.use(
            (sql) => sql`update history_replacements set updated_at=now()-${time}::interval`,
          ),
        );

      const stored = yield* upload([header, prompt]);
      yield* upload([header, prompt, reply.slice(0, 40)], 4);

      yield* pause("23 hours");
      yield* transcriptReplacer.finishAndTidy;
      assert.equal((yield* staged).length, 4);

      yield* pause("25 hours");
      yield* transcriptReplacer.finishAndTidy;
      assert.deepEqual(yield* staged, []);
      assert.deepEqual(yield* history.position(machineId, key), {
        _tag: "Position",
        position: stored,
      });
      assert.equal((yield* bodies).length, 2);
    }),
  ),
);

test(
  "deleting a session deletes a resend that hasn't finished",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, staged, rpc, owner, key } = yield* replaced;
      yield* upload([header, prompt]);
      yield* upload([header, prompt, reply.slice(0, 40)], 4);

      const purge = { _tag: "Purge", session: key.session, otherCopies: 0 } as const;
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.deepEqual(yield* staged, []);
    }),
  ),
);
