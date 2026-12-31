import { randomUUID } from "node:crypto";

import { Array, Cause, Context, Effect, Layer, Logger, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuditLog } from "../activity/auditLog.ts";
import { recordedEntries } from "../activity/testAuditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { execute, installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { HistoryIngest } from "./historyIngest.ts";
import { lockHistory } from "./lockHistory.ts";
import { purgeSession } from "./manageHistory.ts";
import { hubSessionId } from "./recordingId.ts";
import {
  call,
  claudeResponse,
  withEarlierClaudeUsage,
  common,
  correction,
  folder,
  header,
  line,
  orchard,
  origin,
  setup,
  usageRead,
} from "./testHistory.ts";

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

const machineOwner = Effect.fnUntraced(function* (machine: MachineId) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select owner from machines where id=${machine}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })))),
  );

  assert(row);

  return row.owner;
});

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
        { tool: "deepseek", enabled: true },
        { tool: "grok-build", enabled: true },
        { tool: "pi", enabled: true },
        { tool: "opencode", enabled: true },
        { tool: "kimi-code", enabled: true },
        { tool: "antigravity", enabled: true },
        { tool: "zcode", enabled: true },
      ]);

      yield* machines.setSessionCollection({ ...codex, enabled: true });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
    }),
  ),
);

test(
  "turning sessions off for a machine refuses every agent's uploads, keeps its history and its choices",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, key, claude, start, reader } = yield* collected;
      const sessions = { machineId, feature: "sessions" } as const;

      yield* machines.setSessionCollection({ machineId, tool: "claude-code", enabled: false });
      yield* machines.setFeature({ ...sessions, enabled: false });
      assert.equal((yield* history.append(machineId, start))._tag, "Denied");
      assert.equal((yield* history.position(machineId, key))._tag, "Denied");
      assert.equal((yield* reader.client("Search", { text: "--revision=1" })).hits.length, 1);

      yield* machines.setFeature({ ...sessions, enabled: true });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
      assert.equal((yield* history.position(machineId, claude))._tag, "Denied");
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
  "a queued upload lets the machine report its status and honours collection being turned off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, key, position, database, reader } = yield* setup;
      const owner = yield* machineOwner(machineId).pipe(Effect.provide(database));

      const [, reply] = yield* overlapWrites(
        lockHistory(owner),
        history.append(machineId, { ...key, position, target: 2, pieces: [header, call] }),
        Effect.gen(function* () {
          yield* machines.recordSeen(machineId);
          yield* machines.setSessionCollection({ machineId, tool: key.tool, enabled: false });
        }),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
      assert.deepEqual((yield* reader.client("Sessions", {})).sessions, []);
    }),
  ),
);

test(
  "removing a machine while an append waits for its session prevents the write",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, key, database, sql } = yield* collected;
      const saved = yield* history.position(machineId, key);
      assert(saved._tag === "Position");

      const [, reply] = yield* overlapWrites(
        sql`select 1 from history_sessions where session=${key.session} for update`,
        history.append(machineId, {
          ...key,
          position: saved.position,
          target: 3,
          pieces: [correction],
        }),
        machines.remove(machineId),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
      assert.deepEqual(
        yield* sql`select ordinal from history_events where session=${key.session}
        order by ordinal`,
        [{ ordinal: 0 }, { ordinal: 1 }],
      );
    }),
  ),
);

test(
  "activity waiting for a session reader lets the machine report and rechecks the owner",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machines, machineId, key, database, sql, signIn } = yield* collected;
      const saved = yield* history.position(machineId, key);
      assert(saved._tag === "Position");
      yield* signIn("other");

      const [, reply] = yield* overlapWrites(
        sql`select 1 from history_sessions where session=${key.session} for share`,
        history.activity(machineId, {
          ...key,
          transcript: saved.position,
          rows: [{ kind: "tool", key: "one", event: 1, outcome: "ok" }],
        }),
        Effect.gen(function* () {
          yield* machines.recordSeen(machineId);
          yield* sql`update machines set owner=(select id from users where email='other@example.test')
            where id=${machineId}`;
        }),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
      assert.deepEqual(yield* sql`select 1 from history_activity where session=${key.session}`, []);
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

const paired = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { machineId, history, signIn } = hub;
  const owner = yield* signIn("owner");

  const upload = (ingest: HistoryIngest["Service"] = history) =>
    ingest.append(machineId, {
      _tag: "Start",
      version: 4,
      tool: "codex",
      session: randomUUID(),
      subagent: null,
      origin,
      target: 2,
      pieces: [header, call],
    });

  return { ...hub, owner, upload };
});

test(
  "a hub that holds collected sessions won't start with sign-in off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, database } = yield* paired;
      assert.equal((yield* upload())._tag, "Position");

      const restarted = yield* Layer.build(AuthSettingsStore.layer).pipe(
        Effect.provide(Layer.merge(database, testHubConfig({ authModeOverride: "none" }))),
        Effect.exit,
      );

      assert(restarted._tag === "Failure");
      assert(Cause.pretty(restarted.cause).includes("FLEETFROG_AUTH_MODE"));
    }),
  ),
);

test(
  "a hub collects nothing until someone can sign in, or while its environment opens it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { auth, upload, database } = yield* paired;

      const overridden = yield* Layer.build(
        HistoryIngest.layer.pipe(
          Layer.provide(AuthSettingsStore.layer),
          Layer.provide(Layer.merge(database, testHubConfig({ authModeOverride: "none" }))),
        ),
      );

      assert.equal((yield* upload(Context.get(overridden, HistoryIngest)))._tag, "Denied");

      const [, reply] = yield* overlapWrites(
        auth.update((settings) => ({ ...settings, passwords: false })),
        upload(),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
      yield* auth.update((settings) => ({ ...settings, passwords: true }));
      assert.equal((yield* upload())._tag, "Position");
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
  "deleting the project an owner moved a session into returns it to its repository's project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, rpc, owner, project, create, reader } = hub;
      const chosen = randomUUID();
      yield* history.append(machineId, { ...key, position, target: 1, pieces: [header] });
      yield* create(chosen, hub.editor.client, "remote:example.test/chosen");

      const move = { _tag: "Move", session: key.session, from: project, project: chosen };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");

      const deletion = { _tag: "Delete", projectId: chosen, revision: 2, commandId: randomUUID() };
      assert.equal((yield* rpc(owner, deletion)).outcome, "Success");

      assert.match(yield* reader.client("Session", { session: key.session }), {
        session: { project, matchedProject: project, requiredProjects: [project, chosen] },
      });
    }),
  ),
);

test(
  "moving a session to another project is recorded once, without naming the session",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { rpc, owner, project, key, database, create, editor, history, machineId } = hub;
      const at = "2026-01-01T00:00:00Z";
      const reply = line({ ...common, at, kind: "assistant", body: "Check the pump" });
      const start = { ...key, position: hub.position, target: 2, pieces: [header, reply] };

      const main = yield* history.append(machineId, {
        ...start,
        target: 3,
        pieces: [header, reply, correction],
      });

      assert.equal(main._tag, "Position");
      const pond = randomUUID();
      yield* create(pond, editor.client, "remote:example.test/pond");
      yield* execute(editor.client, {
        _tag: "Rename",
        projectId: pond,
        commandId: randomUUID(),
        revision: 2,
        name: "Pond",
      });

      const move = { _tag: "Move", session: key.session, from: project, project: pond };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      assert.equal((yield* rpc(owner, move)).outcome, "Success");

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const recorded = yield* recordedEntries(sql, ["Sessions"]);

      assert.match(recorded, [
        { event: { _tag: "SessionMoved" }, detail: { name: "Pond", previousName: "Orchard" } },
      ]);
      assert.notContains(JSON.stringify(recorded), key.session);

      const copy = randomUUID();
      yield* history.append(machineId, { ...start, session: copy });
      yield* hub.copyFinder.findCopies;
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      assert.equal((yield* recordedEntries(sql, ["Sessions"])).length, 2);
    }),
  ),
);

test(
  "a project edit waits for a write that changes the sessions it moves",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, rpc, owner, editor, project, database } = hub;
      const second = SessionId.make(randomUUID());
      const batch = { ...key, position, target: 1, pieces: [header] };
      yield* history.append(machineId, batch);
      yield* history.append(machineId, { ...batch, session: second });

      const later = randomUUID();
      const commandId = randomUUID();
      const deletion = { _tag: "Delete", projectId: project, revision: 2, commandId };

      const link = {
        _tag: "Link",
        projectId: later,
        linkId: randomUUID(),
        commandId: randomUUID(),
        key: orchard,
        purpose: "API",
      };

      yield* execute(editor.client, {
        _tag: "Create",
        projectId: later,
        name: "Orchard",
        commandId: randomUUID(),
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const account = yield* machineOwner(machineId);

        const change = (session: typeof SessionId.Type) =>
          sql`update history_sessions set machine=machine
            where owner=${account} and session=${session}`;

        const [, deleted] = yield* overlapWrites(
          Effect.andThen(lockHistory(account), change(key.session)),
          rpc(owner, deletion),
          change(second),
        );

        assert.equal(deleted.outcome, "Success");

        const [, linked] = yield* overlapWrites(
          Effect.andThen(lockHistory(account), change(second)),
          rpc(owner, link),
          change(key.session),
        );

        assert.equal(linked.outcome, "Success");
      }).pipe(Effect.provide(database));

      assert.equal(yield* projectOf(hub, key.session), later);
      assert.equal(yield* projectOf(hub, second), later);
    }),
  ),
);

test(
  "a project can be deleted while its owner's account is changing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, rpc, owner, project, database } = yield* setup;
      const commandId = randomUUID();
      const deletion = { _tag: "Delete", projectId: project, revision: 2, commandId };

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const account = yield* machineOwner(machineId);

        const [, deleted] = yield* overlapWrites(
          sql`lock table users in share row exclusive mode`,
          rpc(owner, deletion),
          sql`update users set display_name='Rosella' where id=${account}`,
        );

        assert.equal(deleted.outcome, "Success");
      }).pipe(Effect.provide(database));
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
      assert.match(yield* client("Usage", usageRead), { groups: [] });
      assert.equal((yield* Effect.flip(client("Session", read)))._tag, "Denied");
    }),
  ),
);

test(
  "a session sent again after its folder is gone keeps its repository and project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, project } = hub;
      const batch = { ...key, position, target: 2 };
      yield* history.append(machineId, { ...batch, pieces: [header, prompt("[redacted]")] });

      const again = { ...batch, pieces: [header, prompt("Water the pears")] };
      const parent = { ...origin.repository, path: "farm" };

      for (const repository of [null, parent]) {
        yield* history.append(machineId, { ...again, origin: { ...origin, repository } });
        assert.equal(yield* projectOf(hub, key.session), project);
      }

      const elsewhere = { ...origin, repository: null, folder: "/elsewhere" };
      yield* history.append(machineId, { ...batch, pieces: [header, call], origin: elsewhere });
      assert.equal(yield* projectOf(hub, key.session), null);
    }),
  ),
);

test(
  "a rewritten recording replaces the stored one only once all of it has arrived",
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
      const stored = yield* reader.client("Session", read);
      assert.equal(stored.session.incomplete, false);
      assert.match(stored.events, [
        {},
        { event: { body: "First pump" } },
        { event: { kind: "call" } },
        { event: { body: "Corrected to revision two." } },
      ]);
      assert.deepEqual((yield* reader.client("Search", { text: "Second pump" })).hits, []);

      const rest = { ...batch, position: half.position, pieces: [call, correction] };
      assert.equal((yield* history.append(machineId, rest))._tag, "Position");
      const page = yield* reader.client("Session", read);
      assert.equal(page.session.incomplete, false);
      assert.equal(page.events.length, 4);
      assert.deepEqual((yield* reader.client("Search", { text: "First pump" })).hits, []);
      assert.match((yield* reader.client("Search", { text: "Second pump" })).hits, [
        { ordinal: 1 },
      ]);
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
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: main, otherCopies: 0 })).outcome,
        "Success",
      );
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
  "a subagent first uploaded while its session is purged is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, position, reader, database } = yield* setup;
      const batch = { ...claude, position, target: 1, pieces: [header] };
      yield* history.append(machineId, batch);
      const [main] = (yield* reader.client("Sessions", {})).sessions;
      assert(main);
      const owner = yield* machineOwner(machineId).pipe(Effect.provide(database));

      const [, reply] = yield* overlapWrites(
        purgeSession(owner, { session: main.session, otherCopies: 0 }),
        history.append(machineId, {
          ...batch,
          subagent: "a1b2c3",
          origin: { ...origin, parent: claude.session },
        }),
      ).pipe(Effect.provide(AuditLog.layer.pipe(Layer.provideMerge(database))));

      assert.equal(reply._tag, "Held");
      assert.deepEqual((yield* reader.client("Sessions", {})).sessions, []);
    }),
  ),
);

test(
  "a purge also refuses what a refused subagent starts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, rpc, owner } = yield* collected;
      const child = randomUUID();
      const batch = { ...key, position, target: 1, pieces: [header] };

      const startedBy = (parent: string, session: string) =>
        history.append(machineId, { ...batch, session, origin: { ...origin, parent } });

      const early = yield* startedBy(child, randomUUID());
      assert.equal(early._tag, "Position");
      yield* rpc(owner, { _tag: "Purge", session: key.session, otherCopies: 0 });
      assert.equal((yield* startedBy(key.session, child))._tag, "Held");
      assert.equal((yield* startedBy(child, randomUUID()))._tag, "Held");
      assert.deepEqual((yield* reader.client("Sessions", {})).sessions, []);
    }),
  ),
);

test(
  "a fork that was collected before its original was purged keeps collecting, and the purge is recorded once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, rpc, owner, database, copyFinder } =
        yield* collected;

      const session = randomUUID();

      const fork = {
        ...key,
        session,
        position,
        target: 1,
        pieces: [header],
        origin: { ...origin, forkedFrom: key.session },
      };

      yield* history.append(machineId, fork);
      yield* copyFinder.findCopies;
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const purge = { _tag: "Purge", session: key.session, otherCopies: 0 };
      yield* rpc(owner, purge);
      yield* rpc(owner, purge);
      const recorded = yield* recordedEntries(sql, ["Sessions"]);
      assert.match(recorded, [{ event: { _tag: "SessionDeleted" }, detail: {} }]);
      assert.notContains(JSON.stringify(recorded), key.session);
      const rewritten = { ...fork, target: 2, pieces: [header, correction] };
      assert.equal((yield* history.append(machineId, rewritten))._tag, "Position");
      assert.match((yield* reader.client("Sessions", {})).sessions, [{ session, events: 2 }]);
    }),
  ),
);

const secondMachine = Effect.fnUntraced(function* ({ machines, now }: Hub) {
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
    purpose: null,
    features: { repositories: true, sessions: true },
  });

  return second;
});

test(
  "the hub reports sessions blocked by another paired machine without naming them or counting deleted ones",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* collected;
      const { history, machineId, key, owner, rpc, start } = hub;
      const second = yield* secondMachine(hub);
      const logs: string[] = [];
      const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);

      const check = (machine: MachineId) =>
        history.position(machine, key).pipe(Effect.provide(logger));

      const reports = () => logs.filter((entry) => entry.includes("still paired"));

      assert.equal((yield* check(machineId))._tag, "Position");
      assert.equal(reports().length, 0);
      assert.equal((yield* check(second))._tag, "Held");
      assert.equal(reports().length, 1);
      assert.match(JSON.parse(reports()[0] ?? ""), {
        annotations: { machine: second, tool: key.tool, blocked: 1 },
      });
      assert(!reports().join("").includes(key.session));

      const raced = yield* history.append(second, start).pipe(Effect.provide(logger));
      assert.equal(raced._tag, "Held");
      assert.equal(reports().length, 2);

      yield* rpc(owner, { _tag: "Purge", session: key.session, otherCopies: 0 });
      assert.equal((yield* check(second))._tag, "Held");
      assert.equal(reports().length, 2);
    }),
  ),
);

test(
  "another machine continues a session once the first machine is removed",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* collected;
      const { history, machines, machineId, start, key, project, create, editor, reader } = hub;
      const second = yield* secondMachine(hub);

      assert.equal((yield* history.position(second, key))._tag, "Held");
      assert.equal((yield* history.append(second, start))._tag, "Held");
      const garden = randomUUID();
      yield* create(garden, editor.client, "remote:example.test/garden");
      yield* addFolder({ ...hub, machineId: second }, garden, folder);
      assert.equal(yield* projectOf(hub, key.session), project);

      yield* machines.remove(machineId);
      const current = yield* history.position(second, key);
      assert(current._tag === "Position");
      const next = { ...start, target: 3, position: current.position, pieces: [correction] };
      assert.equal((yield* history.append(second, next))._tag, "Position");
      assert.match(yield* reader.client("Session", { session: key.session }), {
        session: { machine: second, events: 3, project: garden },
      });
    }),
  ),
);

test(
  "claiming an unchanged Claude session keeps the original collection date in Usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, machines, claude, reader } = hub;
      const second = yield* secondMachine(hub);

      yield* withEarlierClaudeUsage(hub);
      yield* machines.remove(machineId);
      assert.equal((yield* history.position(second, claude))._tag, "Position");
      assert.match(
        yield* reader.client("Usage", { ...usageRead, from: "2026-05-01", machine: second }),
        {
          total: { output: 5 },
          claudeUsageMayBeIncompleteBefore: "2026-06-10",
        },
      );
    }),
  ),
);

test(
  "claiming a hidden Claude session leaves the reader's own project cutoff unchanged",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, machines, claude, reader, project, owner, rpc } = hub;
      const retired = yield* secondMachine(hub);
      const hidden = { ...claude, session: randomUUID() };

      yield* withEarlierClaudeUsage(hub);
      yield* history.append(retired, {
        ...hidden,
        origin: pondOrigin,
        position: hub.position,
        target: 2,
        pieces: [header, claudeResponse("hidden", "2026-03-28T10:00:00Z", 7)],
      });
      yield* hub.usageCounter.countStale;
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update claude_collection set observed_at='2026-04-10T10:00:00Z'
          where machine=${retired}`,
      ).pipe(Effect.provide(hub.database));
      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project],
        historyRead: true,
        label: "Planner",
      });

      const report = reader.client("Usage", {
        ...usageRead,
        from: "2026-03-01",
        machine: machineId,
      });

      const expected = { total: { output: 5 }, claudeUsageMayBeIncompleteBefore: "2026-06-10" };
      assert.match(yield* report, expected);
      yield* machines.remove(retired);
      assert.equal((yield* history.position(machineId, hidden))._tag, "Position");
      assert.match(yield* report, expected);
    }),
  ),
);

const uploadedElsewhere = Effect.fnUntraced(function* (hub: Hub, machine: MachineId) {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* machineOwner(machine);
  yield* lockHistory(owner);
  yield* sql`insert into history_sessions(owner,session,machine,target)
    values (${owner},${hub.key.session},${machine},2)
    on conflict(owner,session) do update set machine=excluded.machine`;
});

test(
  "a machine that starts a session while another first uploads it is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, database, reader } = hub;
      const second = yield* secondMachine(hub);

      const [, reply] = yield* overlapWrites(
        uploadedElsewhere(hub, machineId),
        history.append(second, { ...key, position, target: 2, pieces: [header, call] }),
      ).pipe(Effect.provide(AuditLog.layer.pipe(Layer.provideMerge(database))));

      assert.equal(reply._tag, "Held");
      assert.match((yield* reader.client("Sessions", {})).sessions, [
        { machine: machineId, events: 0 },
      ]);
    }),
  ),
);

test(
  "a machine that asks for an abandoned session while another takes it over is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* collected;
      const { history, machines, machineId, key, database } = hub;
      const second = yield* secondMachine(hub);
      const third = yield* secondMachine(hub);
      yield* machines.remove(machineId);

      const [, reply] = yield* overlapWrites(
        uploadedElsewhere(hub, second),
        history.position(third, key),
      ).pipe(Effect.provide(AuditLog.layer.pipe(Layer.provideMerge(database))));

      assert.equal(reply._tag, "Held");
      assert.equal((yield* history.position(second, key))._tag, "Position");
    }),
  ),
);

test(
  "a position request doesn't block its owner's account from being deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* collected;
      const owner = yield* machineOwner(machineId).pipe(Effect.provide(database));

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select id from users where id=${owner} for update`,
          history.position(machineId, key),
          sql`update machines set owner=null where owner=${owner}`,
        ),
      ).pipe(Effect.provide(database));

      assert.equal(reply._tag, "Denied");
    }),
  ),
);

const startedBy = (
  hub: Hub,
  parent: string,
  session: string,
  place: typeof origin | typeof pondOrigin = origin,
) =>
  hub.history.append(hub.machineId, {
    ...hub.key,
    position: hub.position,
    session,
    target: 2,
    pieces: [header, prompt("Drain the pond")],
    origin: { ...place, parent },
  });

test(
  "a session and its subagents always share a project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader, rpc, owner, project, create } = hub;
      const lantern = randomUUID();
      const pond = randomUUID();
      yield* create(lantern, hub.editor.client, "remote:example.test/lantern");
      yield* create(pond, hub.editor.client, "remote:example.test/pond");
      const child = randomUUID();
      const late = randomUUID();
      const early = randomUUID();
      const { session } = key;

      const projects = reader
        .client("Sessions", {})
        .pipe(Effect.map(({ sessions }) => sessions.map((item) => item.project)));

      yield* history.append(machineId, { ...key, position, target: 1, pieces: [header] });
      yield* startedBy(hub, session, child, pondOrigin);
      yield* startedBy(hub, child, randomUUID());
      yield* startedBy(hub, late, early, pondOrigin);
      assert.equal(yield* projectOf(hub, child), project);
      assert.equal(yield* projectOf(hub, early), pond);

      const move = { _tag: "Move", session, from: project, project: lantern };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      yield* startedBy(hub, session, late);
      yield* startedBy(hub, child, randomUUID());
      assert.deepEqual(
        yield* projects,
        Array.makeBy(6, () => lantern),
      );

      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project, pond],
        historyRead: true,
        label: "Planner",
      });
      assert.deepEqual((yield* reader.client("Search", { text: "pond" })).hits, []);

      const back = { ...move, session: child, from: lantern, project };
      assert.equal((yield* rpc(owner, back)).outcome, "Success");
      yield* startedBy(hub, session, randomUUID());
      assert.deepEqual(yield* projects, []);
    }),
  ),
);

test(
  "moving a subagent moves the conversation it later turns out to belong to",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, position, reader, rpc, owner, project, create } = hub;
      const lantern = randomUUID();
      const pond = randomUUID();
      yield* create(lantern, hub.editor.client, "remote:example.test/lantern");
      yield* create(pond, hub.editor.client, "remote:example.test/pond");
      const child = randomUUID();
      const nested = randomUUID();

      const projects = reader
        .client("Sessions", {})
        .pipe(Effect.map(({ sessions }) => sessions.map((item) => item.project)));

      yield* startedBy(hub, child, nested);
      const move = { _tag: "Move", session: nested, from: project, project: lantern };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");

      yield* startedBy(hub, key.session, child);
      assert.deepEqual(yield* projects, [lantern, lantern]);
      yield* history.append(machineId, { ...key, position, target: 1, pieces: [header] });
      yield* addFolder(hub, pond, folder);
      assert.deepEqual(yield* projects, [lantern, lantern, lantern]);

      yield* rpc(owner, {
        _tag: "Update",
        id: reader.id,
        revision: 2,
        projects: [project, pond],
        historyRead: true,
        label: "Planner",
      });
      assert.deepEqual(yield* projects, []);
    }),
  ),
);

test(
  "repeating a move changes nothing once the conversation is in that project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { rpc, owner, project, create, key } = hub;
      const pond = randomUUID();
      yield* create(pond, hub.editor.client, "remote:example.test/pond");
      const child = randomUUID();

      yield* startedBy(hub, key.session, child);
      const move = { _tag: "Move", session: child, from: project, project: pond };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      yield* startedBy(hub, randomUUID(), key.session, pondOrigin);
      assert.equal((yield* rpc(owner, move)).outcome, "Success");

      yield* addFolder(hub, project, "/pond");
      assert.equal(yield* projectOf(hub, child), pond);
      assert.equal(yield* projectOf(hub, key.session), pond);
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
        setSessionAccess,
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
      yield* setSessionAccess(other, otherGrant.id, true);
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

test(
  "only a machine's owner can read how many sessions it holds",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machines, machineId, rpc, owner, signIn, reader } = yield* setup;
      const counts = [{ tool: "codex", found: 3, collected: 2 }] as const;
      yield* machines.recordCollectionCounts({ machineId, counts });
      const read = { _tag: "CollectionCounts" };
      assert.match(yield* rpc(owner, read), { value: [{ machine: machineId, counts }] });
      assert.match(yield* rpc(yield* signIn("other"), read), { value: [] });
      assert.equal((yield* Effect.flip(reader.client("CollectionCounts", {})))._tag, "Denied");
    }),
  ),
);

test(
  "a machine's session takes its project from its own machine's subagents, never another's",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, claude, position, machineId, machines, project, sql } = hub;
      const [first] = yield* machines.all;
      assert(first);
      const other = MachineId.make(randomUUID());

      yield* machines.create({
        id: other,
        tokenHash: "other",
        info: first.info,
        discoveryRoots: [],
        pairedAt: hub.now,
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
      });

      const record = Effect.fnUntraced(function* (
        machine: MachineId,
        links: { readonly parent?: string; readonly forkedFrom?: string } = {},
        session: string = randomUUID(),
      ) {
        yield* history.append(machine, {
          ...claude,
          session,
          position,
          target: 2,
          origin: { folder: null, repository: null, parent: null, forkedFrom: null, ...links },
          pieces: [line({ ...common, kind: "session", body: "/pond" }), prompt("Dredge it")],
        });

        return session;
      });

      const assignedTo = (session: string) =>
        sql`select assigned_project from history_sessions where source_session=${session}`;

      const placed = yield* record(machineId);
      yield* sql`update history_sessions set assigned_project=${project} where source_session=${placed}`;

      for (const [machine, expected] of [
        [machineId, project],
        [other, null],
      ] as const) {
        const main = yield* record(machine);
        const between = randomUUID();
        yield* record(machineId, { parent: between, forkedFrom: placed });
        yield* record(machineId, { parent: main }, between);

        assert.deepEqual(yield* assignedTo(main), [{ assigned_project: expected }]);

        const late = randomUUID();
        yield* record(machineId, { parent: late, forkedFrom: placed });
        yield* record(machine, {}, late);

        assert.deepEqual(yield* assignedTo(late), [{ assigned_project: expected }]);
      }
    }),
  ),
);

test(
  "a Claude scratchpad identifies a starter that arrives later without making the session a subagent",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const { history, machineId, key, claude, position, project, reader, describer, owner, rpc } =
        hub;

      const starter = hubSessionId("claude-code", {
        session: NativeSessionId.make(claude.session),
        subagent: null,
      });

      const scratch = `/private/tmp/claude-501/-private-path-backend/${claude.session}/scratchpad`;

      const upload = Effect.fnUntraced(function* (
        path: string,
        at: string,
        session: string = randomUUID(),
      ) {
        const pieces = [header, line({ ...common, at, kind: "user", body: "Check the pond." })];
        yield* history.append(machineId, {
          ...key,
          session,
          position,
          pieces,
          target: pieces.length,
          origin: { ...origin, folder: path, repository: null },
        });

        return session;
      });

      const later = "2026-09-01T10:01:00.000Z";
      const child = yield* upload(`${scratch}/work`, later);
      const earlier = yield* upload(scratch, "2026-09-01T09:59:00.000Z");
      const unrelated = yield* upload(scratch.replace("-backend", "-another"), later);
      const escaped = yield* upload(`${scratch}/../elsewhere`, later);
      yield* describer.describeUnread;
      assert.equal(yield* projectOf(hub, child), null);
      const pieces = [header, claudeResponse("work", "2026-09-01T10:00:00.000Z", 4)];
      yield* history.append(machineId, { ...claude, position, pieces, target: pieces.length });
      yield* describer.describeUnread;
      const children = yield* reader.client("Sessions", { startedBy: starter });
      assert.match(children.sessions, [
        { session: child, project, startedBy: { session: starter, kind: "app" } },
      ]);

      for (const id of [earlier, unrelated, escaped]) {
        assert.equal(yield* projectOf(hub, id), null);
      }

      const nestedId = randomUUID();
      const nestedFolder = `${scratch}/nested`;
      const encoded = nestedFolder.replaceAll(/[^a-zA-Z0-9]/g, "-");

      const leaf = yield* upload(
        `/tmp/claude/${encoded}/${nestedId}/scratchpad`,
        "2026-09-01T10:02:00.000Z",
      );

      const nestedPieces = [header, claudeResponse("nested", later, 2)];
      yield* history.append(machineId, {
        ...claude,
        session: nestedId,
        position,
        pieces: nestedPieces,
        target: nestedPieces.length,
        origin: { ...origin, folder: nestedFolder, repository: null },
      });
      const sibling = yield* upload(`${scratch}/second`, later);
      yield* describer.describeUnread;
      assert.equal(yield* projectOf(hub, sibling), project);

      const changed = yield* upload(scratch, later);
      yield* describer.describeUnread;
      assert.equal(yield* projectOf(hub, changed), project);
      yield* upload(scratch.replace(claude.session, randomUUID()), later, changed);
      yield* describer.describeUnread;
      assert.equal(yield* projectOf(hub, changed), null);

      const separate = randomUUID();
      yield* hub.create(separate, hub.editor.client, "remote:example.test/garden");
      yield* addFolder(hub, separate, `${scratch}/work`);
      assert.equal(yield* projectOf(hub, child), separate);
      assert.equal(yield* projectOf(hub, leaf), project);
      yield* rpc(owner, { _tag: "Purge", session: starter, otherCopies: 0 });
      assert.equal(yield* projectOf(hub, child), separate);
      assert.equal(yield* projectOf(hub, sibling), project);
      assert.equal(
        (yield* reader.client("Outline", { session: SessionId.make(child) })).session.startedBy,
        null,
      );
    }),
  ),
);
