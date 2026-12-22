import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hubSessionId } from "../history/historyIngest.ts";
import { lockHistory } from "../history/lockHistory.ts";
import {
  common,
  header,
  line,
  origin,
  readTokens,
  setup,
  tokens,
  usage,
  usageRead,
} from "../history/testHistory.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";

const response = (message: string, at: string, output: number) =>
  line({
    ...common,
    at,
    kind: "usage",
    model: "heron",
    request: "request-" + message,
    claude: {
      message,
      uncached: 10,
      cached: 100,
      cacheWrite: 5,
      output,
      reasoning: null,
    },
    last: null,
    total: null,
  });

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
        (yield* rpc(owner, { _tag: "Purge", session: longest.session })).outcome,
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
        (yield* rpc(owner, { _tag: "Purge", session: shortest.session })).outcome,
        "Success",
      );
      assert.match(yield* readTokens(hub, reader.client), [{ sessions: 1, output: 7 }]);
    }),
  ),
);

test(
  "days start at midnight in the reader's time zone and one day splits into hours",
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

      const read = { ...usageRead, timeZone: "Asia/Kolkata", by: "model" } as const;
      const days = yield* reader.client("Usage", read);

      assert.deepEqual(days.series, [
        { start: "2026-06-02", id: "heron", tokens: 116 },
        { start: "2026-06-03", id: "heron", tokens: 236 },
      ]);

      const day = yield* reader.client("Usage", { ...read, from: "2026-06-03", to: "2026-06-03" });

      assert.deepEqual(day.series, [
        { start: "2026-06-03T00:00", id: "heron", tokens: 117 },
        { start: "2026-06-03T12:00", id: "heron", tokens: 119 },
      ]);
      assert.match(day, { total: { sessions: 1, output: 6 }, uncounted: 0 });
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
  "usage excludes other owners and clients without permission",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader, editor, owner, rpc, signIn, permit } = hub;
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

      yield* rpc(owner, { ...permit, read: false });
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

test(
  "a session uploaded again counts only what the new upload has sent so far",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, claude, position, reader } = hub;

      const upload = Effect.fnUntraced(function* (target: number, pieces: readonly string[]) {
        const stored = yield* history.append(machineId, { ...claude, position, target, pieces });
        assert.equal(stored._tag, "Position");
      });

      const one = response("one", "2026-06-03T10:00:00Z", 1);
      yield* upload(3, [header, one, response("two", "2026-06-03T11:00:00Z", 2)]);
      assert.match(yield* readTokens(hub, reader.client), [{ output: 3 }]);

      yield* upload(4, [header, one]);
      assert.match(yield* readTokens(hub, reader.client), [{ output: 1 }]);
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

      assert.deepEqual(day.series, [{ start: "2025-11-02T00:00", id: "heron", tokens: 236 }]);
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
            where owner=${owner} and claude_session=${session} returning session`;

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
