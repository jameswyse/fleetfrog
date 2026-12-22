import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { execute } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { hubSessionId } from "./historyIngest.ts";
import { call, common, correction, folder, header, line, origin, setup } from "./testHistory.ts";

const prompt = (body: string) => line({ ...common, kind: "user", body });

const pondOrigin = {
  ...origin,
  folder: "/pond",
  repository: { _tag: "Remote", host: "example.test", path: "pond" },
} as const;

const collected = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position } = hub;
  const start = { ...key, position, target: 2, pieces: [header, call] };
  assert.equal((yield* history.append(machineId, start))._tag, "Position");

  return { ...hub, start };
});

type Hub = Effect.Success<typeof setup>;

const addFolder = (hub: Hub, projectId: string, path: string) =>
  execute(hub.editor.client, {
    _tag: "AddReference",
    projectId,
    commandId: randomUUID(),
    linkId: randomUUID(),
    target: { _tag: "Folder", machineId: hub.machineId, path },
    label: "Folder",
    purpose: "Work",
  });

const projectOf = (hub: Hub, session: string) =>
  hub.reader.client("Sessions", {}).pipe(
    Effect.map(({ sessions }) => {
      const found = sessions.find((item) => item.session === session);
      assert(found);

      return found.project;
    }),
  );

test(
  "turning an agent off stops its uploads, keeps its history and leaves the other agent on",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, key, claude, start, reader } = yield* collected;
      const codex = { machineId, tool: "codex" } as const;

      yield* machines.setSessionCollection({ ...codex, enabled: false });
      yield* machines.setSessionCollection({ ...codex, enabled: false });
      assert.equal((yield* history.append(machineId, start))._tag, "Denied");
      assert.equal((yield* history.position(machineId, key))._tag, "Denied");
      assert.equal((yield* history.position(machineId, claude))._tag, "Position");
      assert.equal((yield* reader.client("Search", { text: "--revision=1" })).hits.length, 1);
      assert.match((yield* machines.find(machineId)).sessionCollection, [
        { tool: "codex", enabled: false },
        { tool: "claude-code", enabled: true },
      ]);

      yield* machines.setSessionCollection({ ...codex, enabled: true });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
    }),
  ),
);

test(
  "turning an agent off while an upload waits refuses that upload",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, database, reader } = yield* setup;

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`update machines set uncollected_tools='{codex}' where id=${machineId}`,
          history.append(machineId, { ...key, position, target: 2, pieces: [header, call] }),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
      assert.deepEqual((yield* reader.client("Sessions", {})).sessions, []);
    }),
  ),
);

test(
  "a machine without an owner collects nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* setup;
      yield* SqlClient.SqlClient.use((sql) => sql`update machines set owner=null`).pipe(
        Effect.provide(database),
      );
      assert.equal((yield* history.position(machineId, key))._tag, "Denied");
    }),
  ),
);

test(
  "a session joins the one project that links its repository, unless a folder reference is closer",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, project, create, editor } = hub;
      const design = randomUUID();
      const garden = randomUUID();
      yield* create(design, editor.client, "remote:example.test/design");
      yield* create(garden, editor.client, "remote:example.test/garden");
      const settled = randomUUID();
      const elsewhere = { ...origin, folder: "/elsewhere" };
      const settledBatch = { ...key, session: settled, position, target: 1, pieces: [header] };
      yield* history.append(machineId, { ...settledBatch, origin: elsewhere });
      yield* addFolder(hub, garden, "/private-path");
      yield* addFolder(hub, design, `${folder}/design`);

      for (const [place, expected] of [
        [elsewhere, project],
        [{ ...origin, folder: null }, project],
        [origin, garden],
        [{ ...origin, folder: `${folder}/design/icons` }, design],
        [{ ...origin, folder: "/private-pathway" }, project],
        [pondOrigin, null],
        [{ ...pondOrigin, repository: null }, null],
      ] as const) {
        const session = randomUUID();
        const batch = { ...key, session, position, target: 1, pieces: [header], origin: place };
        assert.equal((yield* history.append(machineId, batch))._tag, "Position");
        assert.equal(yield* projectOf(hub, session), expected, JSON.stringify(place));
      }

      yield* create(randomUUID());
      assert.equal(yield* projectOf(hub, settled), project);
      const session = randomUUID();
      yield* history.append(machineId, {
        ...key,
        session,
        position,
        target: 1,
        pieces: [header],
        origin: elsewhere,
      });
      assert.equal(yield* projectOf(hub, session), null);
    }),
  ),
);

test(
  "sessions follow later links and deletions, except the ones the owner moved",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, rpc, owner, create, editor } = hub;
      const moved = randomUUID();
      const batch = { ...key, position, target: 1, pieces: [header], origin: pondOrigin };
      yield* history.append(machineId, batch);
      yield* history.append(machineId, { ...batch, session: moved });
      assert.equal(yield* projectOf(hub, key.session), null);

      const chosen = randomUUID();
      const pond = randomUUID();
      yield* create(chosen, editor.client, "remote:example.test/chosen");
      const move = { _tag: "Move", session: moved, from: null, project: chosen };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      yield* create(pond, editor.client, "remote:example.test/pond");
      assert.equal(yield* projectOf(hub, key.session), pond);
      assert.equal(yield* projectOf(hub, moved), chosen);

      const deletion = { _tag: "Delete", projectId: pond, revision: 2, commandId: randomUUID() };
      assert.equal((yield* rpc(owner, deletion)).outcome, "Success");
      assert.equal(yield* projectOf(hub, key.session), null);
      assert.equal(yield* projectOf(hub, moved), chosen);
    }),
  ),
);

test(
  "a client limited to some projects cannot see sessions that have no project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, rpc, owner, project, reader } = hub;
      const pieces = [header, prompt("Drain the pond")];
      yield* history.append(machineId, { ...key, position, target: 2, pieces, origin: pondOrigin });
      const { client, id } = reader;
      const read = { session: key.session };
      assert.match(yield* client("Session", read), {
        session: { project: null, matchedProject: null, requiredProjects: [] },
      });

      const limited = yield* rpc(owner, {
        _tag: "Update",
        id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      assert.equal(limited.outcome, "Success");
      assert.deepEqual((yield* client("Sessions", {})).sessions, []);
      assert.deepEqual((yield* client("Search", { text: "pond" })).hits, []);
      assert.deepEqual(yield* client("Usage", {}), []);
      assert.equal((yield* Effect.flip(client("Session", read)))._tag, "Denied");
    }),
  ),
);

test(
  "a rewritten recording replaces the stored one without losing events if it stops halfway",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;
      const read = { session: key.session };
      const batch = { ...key, position, target: 4 };
      const pieces = [header, prompt("First pump"), call, correction];
      const first = yield* history.append(machineId, { ...batch, pieces });
      assert.equal(first._tag, "Position");

      const shorter = { ...batch, target: 3, pieces: [header, prompt("Second pump"), call] };
      assert.equal((yield* history.append(machineId, shorter))._tag, "Held");
      assert.deepEqual(yield* history.position(machineId, key), first);

      const half = yield* history.append(machineId, {
        ...batch,
        pieces: [header, prompt("Second pump")],
      });

      assert(half._tag === "Position");
      const partial = yield* reader.client("Session", read);
      assert.equal(partial.session.incomplete, true);
      assert.match(partial.events, [
        {},
        { event: { body: "Second pump" } },
        { event: { kind: "call" } },
        { event: { body: "Corrected to revision two." } },
      ]);

      const rest = { ...batch, position: half.position, pieces: [call, correction] };
      assert.equal((yield* history.append(machineId, rest))._tag, "Position");
      const page = yield* reader.client("Session", read);
      assert.equal(page.session.incomplete, false);
      assert.equal(page.events.length, 4);
      assert.deepEqual((yield* reader.client("Search", { text: "First pump" })).hits, []);
    }),
  ),
);

test(
  "purging a session removes its subagents and keeps later subagents and forks out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, position, reader, rpc, owner } = yield* setup;
      const batch = { ...claude, position, target: 1, pieces: [header] };

      const subagent = {
        ...batch,
        subagent: "a1b2c3",
        origin: { ...origin, parent: claude.session },
      };

      assert.equal((yield* history.append(machineId, batch))._tag, "Position");
      assert.equal((yield* history.append(machineId, subagent))._tag, "Position");
      const { sessions } = yield* reader.client("Sessions", {});
      assert.equal(sessions.length, 2);

      const main = hubSessionId("claude-code", {
        session: NativeSessionId.make(claude.session),
        subagent: null,
      });

      assert(sessions.some(({ session }) => session === main));
      assert.equal((yield* rpc(owner, { _tag: "Purge", session: main })).outcome, "Success");
      assert.deepEqual((yield* reader.client("Sessions", {})).sessions, []);

      const fork = {
        ...batch,
        session: randomUUID(),
        origin: { ...origin, forkedFrom: claude.session },
      };

      for (const later of [batch, subagent, { ...subagent, subagent: "d4e5f6" }, fork]) {
        assert.equal((yield* history.append(machineId, later))._tag, "Held");
      }
    }),
  ),
);

test(
  "another machine's copy waits until the first machine is removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, now, start, key } = yield* collected;
      const [spec] = demoMachines;
      assert(spec);
      const second = MachineId.make(randomUUID());
      yield* machines.create({
        id: second,
        tokenHash: randomUUID(),
        info: machineInfo(spec, now, "1.0.0"),
        pairedAt: now,
        discoveryRoots: [],
        owner: null,
      });

      assert.equal((yield* history.position(second, key))._tag, "Held");
      assert.equal((yield* history.append(second, start))._tag, "Held");
      yield* machines.remove(machineId);
      assert.equal((yield* history.append(second, start))._tag, "Position");
      const next = { ...start, target: 3 };
      const current = yield* history.position(second, key);
      assert(current._tag === "Position");
      assert.equal(
        (yield* history.append(second, {
          ...next,
          position: current.position,
          pieces: [correction],
        }))._tag,
        "Position",
      );
    }),
  ),
);

test(
  "deleting an account erases only that owner's copy of a session",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        start,
        signIn,
        grant,
        rpc,
        reader,
        users,
        sessions,
        key,
        database,
      } = yield* collected;

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));

      const [first] = yield* sql`select owner from machines`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })))),
      );

      assert(first);

      const other = yield* signIn("other");
      const otherGrant = yield* grant(other, "read");
      yield* rpc(other, { _tag: "Permit", grant: otherGrant.id, read: true });
      yield* sql`update machines set owner=(select id from users where email='other@example.test')`;
      const copy = { ...start, pieces: [header, correction] };
      assert.equal((yield* history.append(machineId, copy))._tag, "Position");

      const read = { session: key.session };
      assert.match((yield* reader.client("Session", read)).events, [
        {},
        { event: { kind: "call" } },
      ]);
      yield* users.remove(first.owner, sessions.endForUser(first.owner));
      assert.equal((yield* Effect.flip(reader.client("Session", read)))._tag, "Denied");
      assert.match((yield* otherGrant.client("Session", read)).events, [
        {},
        { event: { kind: "assistant" } },
      ]);
      assert.deepEqual(yield* sql`select 1 from history_events where owner=${first.owner}`, []);
    }),
  ),
);
