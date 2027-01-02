import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { hubSessionId } from "./recordingId.ts";
import { common, folder, line, origin, setup } from "./testHistory.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const time = (minute: number) => new Date(Date.UTC(2026, 5, 3, 10, minute)).toISOString();
const start = line({ ...common, at: time(0), kind: "session", body: folder });
const prompt = line({ ...common, kind: "user", body: "How deep is the pond?" });

const reply = (minute: number, body: string) =>
  line({ ...common, at: time(minute), kind: "assistant", body });

const whole = [start, prompt, reply(1, "Two metres."), reply(2, "Three after rain.")];

const decodeProgress = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      events: Schema.Int,
      target: Schema.Int,
      compared: Schema.Int,
      unplaced: Schema.Boolean,
    }),
  ]),
);

const shortSessions = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, claude, position, database } = hub;

  const begin = Effect.fnUntraced(function* (
    tool: "claude-code" | "codex" = "claude-code",
    forkedFrom: string | null = null,
  ) {
    const recording = { session: NativeSessionId.make(randomUUID()), subagent: null };
    const key = { ...claude, ...recording, tool, target: whole.length };

    const sent = yield* history.append(machineId, {
      ...key,
      position,
      pieces: whole.slice(0, 3),
      origin: { ...origin, forkedFrom },
    });

    assert(sent._tag === "Position");

    return { key, recording, id: hubSessionId(tool, recording), position: sent.position };
  });

  const progress = (session: string) =>
    SqlClient.SqlClient.use(
      (sql) => sql`select events,target,compared_events as compared,
          unplaced_fork_of is not null as unplaced
        from history_sessions where session=${session}`,
    ).pipe(Effect.provide(database), Effect.flatMap(decodeProgress));

  const report = (tool: "claude-code" | "codex", missing: ReadonlyArray<{ session: string }>) =>
    history
      .closeMissing(machineId, {
        tool,
        missing: missing.map(({ session }) => ({
          session: NativeSessionId.make(session),
          subagent: null,
        })),
      })
      .pipe(Effect.map(({ awaited }) => awaited));

  return { ...hub, begin, progress, report };
});

test(
  "a session whose file is gone ends short and keeps what the hub holds",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, progress, reader, copyFinder } = yield* shortSessions;
      const { id, recording } = yield* begin();
      const read = reader.client("Session", { session: id, from: 0 });

      assert.deepEqual(yield* report("claude-code", []), [recording]);
      assert.match((yield* read).session, { incomplete: true, endedShort: false });

      assert.deepEqual(yield* report("claude-code", [recording]), []);
      yield* copyFinder.findCopies;

      const page = yield* read;
      assert.match(page.session, { incomplete: true, endedShort: true });
      assert.equal(page.events.length, 3);
      assert.match(yield* progress(id), [{ events: 3, target: 4, compared: 3 }]);
      assert.match((yield* reader.client("Sessions", {})).sessions, [
        { session: id, incomplete: true, endedShort: true },
      ]);
    }),
  ),
);

test(
  "uploading resumes when the file comes back",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, history, machineId, reader } = yield* shortSessions;
      const { id, key, recording, position } = yield* begin();
      yield* report("claude-code", [recording]);

      const rest = yield* history.append(machineId, { ...key, position, pieces: whole.slice(3) });

      assert.equal(rest._tag, "Position");
      assert.match((yield* reader.client("Session", { session: id, from: 0 })).session, {
        incomplete: false,
        endedShort: false,
      });
    }),
  ),
);

test(
  "a longer file that comes back is waited for again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, history, machineId, reader } = yield* shortSessions;
      const { id, key, recording, position } = yield* begin();
      yield* report("claude-code", [recording]);

      const more = yield* history.append(machineId, {
        ...key,
        target: 6,
        position,
        pieces: whole.slice(3),
      });

      assert.equal(more._tag, "Position");
      assert.match((yield* reader.client("Session", { session: id, from: 0 })).session, {
        incomplete: true,
        endedShort: false,
      });
      assert.deepEqual(yield* report("claude-code", []), [recording]);
    }),
  ),
);

test(
  "a fork is placed once it and the session it came from have ended short",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, progress, copyFinder } = yield* shortSessions;
      const source = yield* begin();
      const fork = yield* begin("claude-code", source.recording.session);

      yield* copyFinder.findCopies;
      assert.match(yield* progress(fork.id), [{ unplaced: true, compared: 0 }]);

      yield* report("claude-code", [source.recording, fork.recording]);
      yield* copyFinder.findCopies;
      assert.match(yield* progress(fork.id), [{ unplaced: false, compared: 3 }]);
      assert.match(yield* progress(source.id), [{ compared: 3 }]);
    }),
  ),
);

test(
  "a copy that ended short leaves its group when it resumes with work of its own",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, history, machineId, copyFinder, database } = yield* shortSessions;
      const source = yield* begin();
      const fork = yield* begin("claude-code", source.recording.session);

      const group = SqlClient.SqlClient.use(
        (sql) => sql`select copy_of from history_sessions where session=${source.id}`,
      ).pipe(Effect.provide(database));

      yield* history.append(machineId, {
        ...fork.key,
        position: fork.position,
        pieces: whole.slice(3),
      });
      yield* report("claude-code", [source.recording]);
      yield* copyFinder.findCopies;
      assert.deepEqual(yield* group, [{ copy_of: fork.id }]);

      yield* history.append(machineId, {
        ...source.key,
        target: 6,
        position: source.position,
        pieces: [reply(3, "Four in the deep end.")],
      });
      yield* copyFinder.findCopies;
      assert.deepEqual(yield* group, [{ copy_of: null }]);
    }),
  ),
);

test(
  "a Codex session that ended short is compared and leaves the queue",
  liveEffect(() =>
    Effect.gen(function* () {
      const { begin, report, progress, copyFinder } = yield* shortSessions;
      const source = yield* begin("codex");
      const fork = yield* begin("codex", source.recording.session);

      assert.deepEqual(
        (yield* report("codex", [])).toSorted((a, b) => a.session.localeCompare(b.session)),
        [source.recording, fork.recording].toSorted((a, b) => a.session.localeCompare(b.session)),
      );
      assert.deepEqual(yield* report("codex", [source.recording, fork.recording]), []);
      yield* copyFinder.findCopies;
      assert.match(yield* progress(source.id), [{ compared: 3 }]);
      assert.match(yield* progress(fork.id), [{ compared: 3 }]);
    }),
  ),
);

test(
  "only the machine that holds a session can end it, and only while the hub waits for more",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* shortSessions;
      const { begin, report, history, machineId, machines, now, reader } = hub;
      const short = yield* begin();
      const finished = yield* begin();
      const [spec] = demoMachines;
      assert(spec);
      const other = MachineId.make(randomUUID());

      yield* machines.create({
        id: other,
        tokenHash: randomUUID(),
        info: machineInfo(spec, now, "1.0.0"),
        pairedAt: now,
        discoveryRoots: [],
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
      });
      yield* history.append(machineId, {
        ...finished.key,
        position: finished.position,
        pieces: whole.slice(3),
      });

      const elsewhere = yield* history.closeMissing(other, {
        tool: "claude-code",
        missing: [short.recording],
      });

      assert.deepEqual(elsewhere.awaited, []);
      assert.deepEqual(yield* report("claude-code", [finished.recording]), [short.recording]);
      assert.deepEqual(yield* report("codex", [{ session: short.id }]), []);

      const read = (session: typeof SessionId.Type) =>
        reader.client("Session", { session, from: 0 }).pipe(Effect.map((page) => page.session));

      assert.match(yield* read(short.id), { incomplete: true, endedShort: false });
      assert.match(yield* read(finished.id), { incomplete: false, endedShort: false });

      yield* machines.setSessionCollection({ machineId, tool: "claude-code", enabled: false });
      assert.deepEqual(yield* report("claude-code", [short.recording]), []);
      assert.match(yield* read(short.id), { endedShort: false });
    }),
  ),
);
