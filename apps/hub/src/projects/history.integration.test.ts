import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { Deferred, Effect, Fiber, Schema, Tracer } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { HistorySources, SourceReceipt } from "@fleetfrog/protocol/dashboard/history";
import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { readSpans, traceReceiver } from "../traceReceiver.testSupport.ts";
import { connect, installationWithMachine } from "./installation.testSupport.ts";

const path = "/rpc/history";
const folder = "/private-path/backend";
const orchard = "remote:example.test/orchard";

const decodeApproval = Schema.decodeUnknownEffect(SourceReceipt);

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { post, signIn, grant, scan, machineId } = hub;
  const owner = yield* signIn("owner");
  const editor = yield* grant(owner, "edit");
  const reader = yield* grant(owner, "read");
  const project = randomUUID();
  yield* scan("orchard");

  const create = Effect.fnUntraced(function* (
    projectId: string,
    client: typeof editor.client = editor.client,
    key: string = orchard,
  ) {
    yield* client.execute({
      _tag: "Create",
      projectId,
      name: "Orchard",
      commandId: randomUUID(),
    });
    yield* client.execute({
      _tag: "Link",
      projectId,
      linkId: randomUUID(),
      commandId: randomUUID(),
      key,
      purpose: "API",
    });
  });

  yield* create(project);
  const approve = { _tag: "Approve", project, machine: machineId, folder, repository: orchard };
  const response = yield* post(path, owner, approve);
  assert.equal(response.status, 200);

  const { source } = yield* decodeApproval(yield* Effect.promise(() => response.json()));

  const session = SessionId.make(randomUUID());
  const key = { source, session, version: 2 };
  const position = { pieces: 0, chain: "" };
  const permit = { _tag: "Permit", grant: reader.id, read: true };
  assert.equal((yield* post(path, owner, permit)).status, 200);

  return { ...hub, owner, editor, reader, project, create, approve, key, position, permit };
});

const common = { at: null, turn: null, model: null };
const line = (event: Schema.JsonObject) => JSON.stringify(event) + "\n";
const header = line({ ...common, kind: "session", body: folder });

const call = line({
  ...common,
  kind: "call",
  body: "test --revision=1",
  call: "one",
  name: "exec_command",
});

const correction = line({ ...common, kind: "assistant", body: "Corrected to revision two." });
const counts = { input: 40, cached: 12, output: 20, reasoning: 4 };

const usage = line({
  ...common,
  kind: "usage",
  model: "swift",
  last: counts,
  total: counts,
  request: null,
});

const approveClaude = Effect.fnUntraced(function* (hub: Effect.Success<typeof setup>) {
  const approval = { ...hub.approve, tool: "claude-code" };
  const response = yield* hub.post(path, hub.owner, approval);
  assert.equal(response.status, 200);

  const { source } = yield* decodeApproval(yield* Effect.promise(() => response.json()));

  return { ...hub.key, version: 3, tool: "claude-code", source } as const;
});

test(
  "an older dashboard cannot list or stop sources it cannot distinguish",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { source } = yield* approveClaude(hub);
      const { machineId, owner, history, post } = hub;
      const lookup = { source, version: 3 };
      const approval = yield* history.source(machineId, lookup);
      assert(approval && "owner" in approval);
      const list = { _tag: "Sources" };
      assert.equal((yield* post(path, owner, list, approval.owner)).status, 403);
      assert.equal(
        (yield* post(path, owner, { _tag: "Stop", source }, approval.owner)).status,
        403,
      );
      assert.equal((yield* post(path, owner, list)).status, 200);
      assert.deepEqual(yield* history.source(machineId, lookup), approval);
    }),
  ),
);

test(
  "a different repository reported at the same path cannot reuse a checkout approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, scan, key, owner, post, approve } = hub;
      const { source } = yield* approveClaude(hub);
      const claude = { source, version: 3 };
      const codex = { source: key.source };
      assert.match(yield* history.source(machineId, claude), { folder });
      assert.match(yield* history.source(machineId, codex), { folder });
      yield* scan("console");
      assert.equal(yield* history.source(machineId, claude), null);
      assert.equal(yield* history.source(machineId, codex), null);

      yield* hub.editor.client.execute({
        _tag: "Link",
        projectId: hub.project,
        key: "remote:example.test/console",
        purpose: "Dashboard",
        commandId: randomUUID(),
        linkId: randomUUID(),
      });
      assert.equal(yield* history.source(machineId, claude), null);
      assert.equal(yield* history.source(machineId, codex), null);
      assert.equal((yield* post(path, owner, approve)).status, 403);
      const replacement = { ...approve, repository: "remote:example.test/console" };
      assert.equal((yield* post(path, owner, replacement)).status, 409);
      assert.equal((yield* post(path, owner, { _tag: "Stop", ...codex })).status, 200);
      const next = yield* post(path, owner, replacement);
      const saved = yield* decodeApproval(yield* Effect.promise(() => next.json()));
      assert.notEqual(saved.source, key.source);
      assert.match(yield* history.source(machineId, saved), { folder });

      yield* scan("orchard");
      assert.equal(yield* history.source(machineId, saved), null);
      assert.match(yield* history.source(machineId, claude), { folder });
      assert.equal(yield* history.source(machineId, codex), null);
    }),
  ),
);

test(
  "a Claude Code approval for the same checkout never authorises a Codex preview or write",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, key, post, owner, position, approve, project } = hub;
      const claude = yield* approveClaude(hub);
      assert.notEqual(claude.source, key.source);
      assert.equal((yield* approveClaude(hub)).source, claude.source);
      const listed = yield* post(path, owner, { _tag: "Sources" });

      const sources = yield* Schema.decodeUnknownEffect(HistorySources)(
        yield* Effect.promise(() => listed.json()),
      );

      assert.equal(sources.length, 2);
      assert.match(
        sources.find((row) => row.id === claude.source),
        { tool: "claude-code", active: true, repository: orchard },
      );
      assert.match(
        sources.find((row) => row.id === key.source),
        { tool: "codex", active: true, repository: orchard },
      );
      const retry = yield* post(path, owner, approve);
      assert.deepEqual(yield* Effect.promise(() => retry.json()), { source: key.source });
      assert.equal((yield* post(path, owner, { ...approve, repository: undefined })).status, 400);
      assert.equal((yield* post(path, owner, { ...approve, tool: "other" })).status, 400);

      const lookup = { source: claude.source };
      assert.equal(yield* history.source(machineId, lookup), null);
      assert.match(yield* history.source(machineId, { ...lookup, version: 3 }), {
        tool: "claude-code",
        project,
        folder,
      });
      assert.match(yield* history.source(machineId, { source: key.source }), {
        tool: "codex",
        project,
        folder,
      });

      for (const wrong of [
        { ...key, source: claude.source },
        { ...claude, source: key.source },
        { ...key, version: 3 },
        { ...claude, version: 2 },
        { ...claude, tool: "codex" },
      ]) {
        assert.equal((yield* history.position(machineId, wrong))._tag, "Denied");
        assert.equal(
          (yield* history.append(machineId, { ...wrong, position, target: 1, pieces: [header] }))
            ._tag,
          "Denied",
        );
      }

      assert.equal((yield* post(path, owner, { _tag: "Stop", source: claude.source })).status, 200);
      assert.equal((yield* history.position(machineId, claude))._tag, "Denied");
      assert.equal((yield* history.position(machineId, key))._tag, "Position");
    }),
  ),
);

test(
  "two tools can record the same session UUID and purge either recording independently",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, position, key, reader, post, owner, project, database } = hub;
      const session = SessionId.make("4e193cb5-6dfa-47aa-9b58-12c8ef42903b");
      const recorded = SessionId.make("50794e31-78df-8967-8f34-014d5bfaab9f");
      const codex = { ...key, session };
      const claude = { ...(yield* approveClaude(hub)), session };

      const first = yield* history.append(machineId, {
        ...codex,
        position,
        target: 2,
        pieces: [header, call],
      });

      assert.equal(first._tag, "Position");
      assert.deepEqual(yield* history.position(machineId, claude), { _tag: "Position", position });
      const batch = { ...claude, position, target: 2, pieces: [header, correction] };
      const saved = yield* history.append(machineId, batch);
      assert.equal(saved._tag, "Position");
      assert.deepEqual(yield* history.append(machineId, batch), saved);
      assert.deepEqual(yield* history.position(machineId, claude), saved);

      const client = reader.client;
      const listed = yield* client.listSessions({ project });
      assert.equal(listed.sessions.length, 2);
      assert.match(
        listed.sessions.find((item) => item.session === recorded),
        { tool: "claude-code" },
      );
      assert.match(
        listed.sessions.find((item) => item.session === session),
        { tool: "codex" },
      );
      assert.match((yield* client.searchHistory({ text: "Corrected" })).hits, [
        { tool: "claude-code", session: recorded },
      ]);
      const read = yield* client.readSession({ session: recorded });
      assert.match(read.session, {
        tool: "claude-code",
        nativeSession: NativeSessionId.make(session),
        incomplete: false,
      });
      const colliding = { ...codex, session: recorded };
      assert.equal((yield* history.position(machineId, colliding))._tag, "Held");
      assert.equal(
        (yield* history.append(machineId, { ...colliding, position, pieces: [header], target: 4 }))
          ._tag,
        "Held",
      );
      assert.deepEqual(yield* client.readSession({ session: recorded }), read);

      const purge = yield* post(path, owner, { _tag: "Purge", session: recorded });
      assert.equal(purge.status, 200);
      assert.match(yield* Effect.promise(() => purge.json()), { session: recorded });
      assert.equal((yield* history.append(machineId, batch))._tag, "Held");
      assert.deepEqual((yield* client.searchHistory({ text: "Corrected" })).hits, []);
      assert.match((yield* client.searchHistory({ text: "--revision=1" })).hits, [
        { session, tool: "codex" },
      ]);
      assert.deepEqual(yield* history.position(machineId, codex), first);
      const receipts = yield* post(path, owner, { _tag: "Receipts" });
      assert.match(yield* Effect.promise(() => receipts.json()), [{ session: recorded }]);
      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          yield* sql`select purge_codex_session(owner,session) from history_sessions where purged`;
          assert.deepEqual(yield* sql`select claude_session from history_sessions where purged`, [
            { claude_session: null },
          ]);
        }),
      ).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a later Claude block completes a response without repeating its tokens or its advisor's",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, position, reader, project, key } = hub;
      const claude = yield* approveClaude(hub);

      const block = {
        ...common,
        kind: "usage",
        model: "swift",
        request: "req_1",
        claude: {
          message: "msg_1",
          uncached: 10,
          cached: 6,
          cacheWrite: 2,
          output: 1,
          reasoning: null,
        },
        last: null,
        total: null,
      };

      const advisor = line({
        ...block,
        model: "heron",
        claude: {
          ...block.claude,
          uncached: 3,
          cached: 0,
          cacheWrite: null,
          output: 2,
          reasoning: 0,
          advisor: 0,
        },
      });

      const first = { position, target: 3, pieces: [header, line(block), advisor] };
      const initial = yield* history.append(machineId, { ...claude, ...first });
      assert(initial._tag === "Position");
      const totals = reader.client.historyUsage({ project });
      assert.match(yield* totals, [{ input: 21, output: 3, cached: 6, unresolved: 0 }]);

      const final = line({
        ...block,
        model: null,
        claude: {
          ...block.claude,
          uncached: null,
          cached: 8,
          cacheWrite: 4,
          output: 5,
          reasoning: 2,
        },
      });

      const next = { ...claude, position: initial.position, target: 5, pieces: [final, advisor] };
      const end = yield* history.append(machineId, next);
      assert(end._tag === "Position");
      assert.deepEqual(yield* history.append(machineId, next), end);

      const expectedUsage = { input: 25, output: 7, cached: 8, reasoning: 2, unresolved: 0 };

      const expected = [
        {
          ...expectedUsage,
          sessions: 1,
          byModel: [
            { model: "heron", input: 3, output: 2 },
            { model: "swift", input: 22, output: 5 },
          ],
        },
      ];

      assert.match(yield* totals, expected);
      assert.match(yield* totals, expected);
      const { sessions } = yield* reader.client.listSessions({ project });
      const [recording] = sessions;
      assert(recording);
      const page = yield* reader.client.readSession({ session: recording.session });
      assert.deepEqual(page.usage, expectedUsage);
      assert.match(page.events[1]?.event, { last: block.last, claude: block.claude });
      assert.equal((yield* history.append(machineId, { ...key, ...first }))._tag, "Held");

      for (const invalid of [
        usage,
        line({ ...block, last: counts }),
        line({ ...block, total: counts }),
      ]) {
        assert.equal(
          (yield* history.append(machineId, {
            ...claude,
            position: end.position,
            target: 6,
            pieces: [invalid],
          }))._tag,
          "Held",
        );
      }

      assert.deepEqual(yield* history.position(machineId, claude), end);
    }),
  ),
);

// oxlint-disable-next-line wyse/no-test-timeout-overrides -- Starting MCP then three CLI processes took this test to 6.5 seconds on four CPUs.
test(
  "a running MCP client can follow a project into history only while the owner permits it",
  { timeout: 8_000 },
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, project, owner, reader, key, position, post, permit } =
        yield* setup;

      const question = "Which lid passed the fit test?";
      const text = "Use the blue lid.";
      const firstPart = "🌏" + "x".repeat(8191);
      const answer = line({ ...common, kind: "assistant", body: firstPart + text });

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 4,
        pieces: [
          header,
          line({ ...common, kind: "user", body: question }),
          answer.slice(0, 4000),
          answer.slice(4000, 8000),
          answer.slice(8000),
          usage,
        ],
      });

      assert.equal(saved._tag, "Position");

      const mcp = yield* connect(reader.env);
      const tools = yield* mcp.listTools();

      const query = (name: string, args: Schema.JsonObject) => {
        const tool = tools.find((item) => item.name === name);
        assert(tool);
        assert.equal(tool.annotations?.readOnlyHint, true);

        return mcp.callTool({ tool, arguments: args });
      };

      const sessions = query("history-sessions", { project });
      const search = query("history-search", { text, project });
      const read = query("history-session", { session: key.session, from: 2, offset: 8192 });
      const totals = query("history-usage", {});
      assert.match((yield* query("history-usage", { project: randomUUID() })).structuredContent, {
        projects: [],
      });
      assert.match((yield* sessions).structuredContent, {
        sessions: [
          { session: key.session, machine: machineId, project, folder, preview: question },
        ],
        before: null,
      });
      assert.match((yield* search).structuredContent, {
        hits: [{ session: key.session, ordinal: 2, offset: 8192 }],
      });
      assert.match((yield* read).structuredContent, {
        events: [
          { ordinal: 2, event: { body: text } },
          { ordinal: 3, event: { kind: "usage" } },
        ],
        usage: counts,
      });
      assert.match((yield* query("history-session", { session: key.session })).structuredContent, {
        events: [
          { ordinal: 0, event: { body: folder } },
          { ordinal: 1, event: { body: question } },
          { ordinal: 2, length: 8192 + text.length, event: { body: firstPart } },
          { ordinal: 3 },
        ],
      });

      const expected = {
        projects: [
          { project, sessions: 1, ...counts, byModel: [{ model: "swift", input: 40, output: 20 }] },
        ],
      };

      assert.match((yield* totals).structuredContent, expected);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const cli = (...args: string[]) =>
        spawner.string(
          ChildProcess.make(process.execPath, ["src/projects/cli.ts", ...args], {
            env: reader.env,
          }),
        );

      const [output, start, full] = yield* Effect.all(
        [
          cli("history-usage", "--project", project),
          cli("history-session", "--session", key.session, "--from", "2", "--offset", "0"),
          cli("history-session", "--session", key.session, "--from", "2"),
        ],
        { concurrency: 3 },
      );

      assert.match(JSON.parse(output), expected);
      assert.match(JSON.parse(start), {
        events: [
          { ordinal: 2, length: 8192 + text.length, event: { body: firstPart } },
          { ordinal: 3 },
        ],
      });
      assert.match(JSON.parse(full), {
        events: [{ ordinal: 2, event: { body: firstPart + text } }, { ordinal: 3 }],
      });

      assert.equal((yield* post(path, owner, { ...permit, read: false })).status, 200);

      for (const request of [sessions, search, read, totals]) {
        const denied = yield* request;
        assert(denied.isError);
        assert.contains(JSON.stringify(denied), "Denied");
        assert.notContains(JSON.stringify(denied), key.session);
        assert.notContains(JSON.stringify(denied), text);
        assert.notContains(JSON.stringify(denied), question);
      }

      assert.match((yield* reader.client.read).projects, [{ projectId: project }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "readers need every project a recording has visited for its previews, messages and cached use",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;

      const { history, machineId, owner, post, key, position, reader, editor, project, create } =
        hub;

      const claude = yield* approveClaude(hub);
      const middle = randomUUID();
      const end = randomUUID();
      yield* create(middle, editor.client, "remote:example.test/middle");
      yield* create(end, editor.client, "remote:example.test/end");
      const { session } = key;
      const user = line({ ...common, kind: "user", body: "Keep garden notes" });

      const stored = yield* history.append(machineId, {
        ...key,
        position,
        target: 4,
        pieces: [header, user, usage],
      });

      assert(stored._tag === "Position");
      assert.equal(
        (yield* history.append(machineId, {
          ...claude,
          position,
          target: 2,
          pieces: [header, user],
        }))._tag,
        "Position",
      );
      const { client, id } = reader;
      assert.match(yield* client.historyUsage(), [{ sessions: 2, project, input: 40 }]);

      const select = Effect.fnUntraced(function* (revision: number, projects: readonly string[]) {
        const saved = yield* post("/rpc/projects/grants", owner, {
          _tag: "Update",
          id,
          revision,
          projects,
          historyRead: true,
          label: "Planner",
        });

        assert.equal(saved.status, 200);
      });

      const move = Effect.fnUntraced(function* (from: string, to: string) {
        assert.equal(
          (yield* post(path, owner, { _tag: "Move", from, session, project: to })).status,
          200,
        );
      });

      yield* select(2, [project, end]);
      assert.equal((yield* client.listSessions({})).sessions.length, 2);
      yield* move(project, middle);
      const visible = { tool: "claude-code", project } as const;
      assert.match(yield* client.listSessions({}), {
        sessions: [{ ...visible, preview: "Keep garden notes" }],
        before: null,
      });
      assert.match(yield* client.searchHistory({ text: "garden" }), {
        hits: [visible],
        before: null,
      });
      assert.match(yield* client.historyUsage(), [{ project, sessions: 1, unknown: 1 }]);
      assert.equal((yield* Effect.flip(client.readSession({ session }))).reason, "Denied");
      assert.equal((yield* Effect.flip(client.historyUsage({ project: middle }))).reason, "Denied");
      assert.equal(
        (yield* Effect.flip(client.searchHistory({ text: "garden", project: middle }))).reason,
        "Denied",
      );
      assert.equal((yield* Effect.flip(client.listSessions({ project: middle }))).reason, "Denied");

      const completed = yield* history.append(machineId, {
        ...key,
        position: stored.position,
        target: 4,
        pieces: [correction],
      });

      assert.equal(completed._tag, "Position");
      yield* move(middle, end);
      assert.deepEqual(yield* client.historyUsage({ project: end }), []);
      assert.equal(
        (yield* Effect.flip(client.readSession({ session, window: "latest" }))).reason,
        "Denied",
      );
      assert.deepEqual((yield* client.searchHistory({ text: "Corrected" })).hits, []);
      yield* select(3, [middle, end]);
      assert.equal((yield* Effect.flip(client.readSession({ session }))).reason, "Denied");
      assert.deepEqual((yield* client.listSessions({})).sessions, []);
      yield* move(end, project);
      yield* select(4, [project]);
      assert.equal((yield* Effect.flip(client.readSession({ session }))).reason, "Denied");
      yield* select(5, [project, end, middle]);
      const page = yield* client.readSession({ session });
      assert.match(page.events[3], { event: { body: "Corrected to revision two." } });
      assert.match(yield* client.historyUsage(), [
        { project, sessions: 2, incomplete: 0, input: 40 },
      ]);
      assert.match((yield* client.searchHistory({ text: "Corrected" })).hits, [
        { session, project },
      ]);
      assert.equal((yield* post(path, owner, { _tag: "Purge", session })).status, 200);
      assert.equal((yield* Effect.flip(client.readSession({ session }))).reason, "Denied");
    }),
  ),
);

test(
  "moving a partial session changes its project without redirecting the original source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, owner, post, key, position, reader, editor, project, create } =
        yield* setup;

      const destination = randomUUID();
      yield* create(destination, editor.client, "remote:example.test/lighting");
      const { session, source } = key;
      const result = line({ ...common, kind: "result", call: "one", body: "Pump ready" });
      const batch = { ...key, target: 4 };

      const first = yield* history.append(machineId, {
        ...batch,
        position,
        pieces: [header, usage, call, result.slice(0, 12)],
      });

      assert(first._tag === "Position");

      const { client } = reader;
      const countsBefore = yield* client.historyUsage();
      assert.match(countsBefore, [{ project, sessions: 1, ...counts, incomplete: 1 }]);

      const move = { _tag: "Move", session, from: project, project: destination };
      const response = yield* post(path, owner, move);
      assert.equal(response.status, 200);
      assert.deepEqual(yield* Effect.promise(() => response.json()), {
        session,
        project: destination,
      });
      assert.equal((yield* post(path, owner, move)).status, 200);
      assert.deepEqual(yield* client.historyUsage({ project }), []);
      assert.deepEqual(
        yield* client.historyUsage({ project: destination }),
        countsBefore.map((row) => ({ ...row, project: destination })),
      );

      assert.deepEqual(yield* history.position(machineId, key), first);
      const rest = { ...batch, position: first.position, pieces: [result.slice(12)] };
      const completed = yield* history.append(machineId, rest);
      assert.equal(completed._tag, "Position");
      assert.deepEqual(yield* history.append(machineId, rest), completed);

      const page = yield* client.readSession({ session });
      assert.match(page.session, {
        project: destination,
        importProject: project,
        source,
        machine: machineId,
        incomplete: false,
      });
      assert.equal(page.events[2]?.counterpart, 3);
      assert.equal(page.events[3]?.counterpart, 2);
      assert.deepEqual((yield* client.listSessions({ project })).sessions, []);
      assert.match((yield* client.listSessions({ project: destination })).sessions, [
        { session, project: destination, folder, source },
      ]);
      const query = { text: "Pump ready" };
      assert.deepEqual((yield* client.searchHistory({ ...query, project })).hits, []);
      assert.match((yield* client.searchHistory({ ...query, project: destination })).hits, [
        { session, project: destination, ordinal: 3 },
      ]);
      assert.match(yield* client.historyUsage(), [
        { project: destination, sessions: 1, ...counts, incomplete: 0 },
      ]);

      const back = { ...move, from: destination, project };
      assert.equal((yield* post(path, owner, back)).status, 200);
      assert.match(yield* client.historyUsage(), [{ project, sessions: 1, ...counts }]);
      assert.match((yield* client.readSession({ session })).session, {
        project,
        importProject: project,
      });
    }),
  ),
);

test(
  "only the owner can move a session to one of their projects and stale changes cannot overwrite it",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        owner,
        reader,
        editor,
        key,
        position,
        post,
        signIn,
        grant,
        create,
        project,
        database,
      } = yield* setup;

      const { session } = key;
      const first = randomUUID();
      const second = randomUUID();
      const outside = randomUUID();
      const other = yield* signIn("other");
      const stranger = yield* grant(other, "edit");
      yield* create(first, editor.client, "remote:example.test/first");
      yield* create(second, editor.client, "remote:example.test/second");
      yield* create(outside, stranger.client);

      const stored = yield* history.append(machineId, {
        ...key,
        position,
        target: 2,
        pieces: [header, usage],
      });

      assert.equal(stored._tag, "Position");
      const move = { _tag: "Move", session, from: project, project: first } as const;
      assert.equal((yield* Effect.flip(reader.client.changeHistory(move))).reason, "Denied");
      const permitEditClient = { _tag: "Permit", grant: editor.id, read: true };
      assert.equal((yield* post(path, owner, permitEditClient)).status, 200);
      assert.match((yield* editor.client.readSession({ session })).session, { project });
      assert.equal((yield* Effect.flip(editor.client.changeHistory(move))).reason, "Denied");
      assert.equal((yield* post(path, owner, { ...move, project: outside })).status, 403);
      assert.equal((yield* post(path, other, { ...move, project: outside })).status, 409);

      const [one, two] = yield* Effect.all(
        [post(path, owner, move), post(path, owner, { ...move, project: second })],
        { concurrency: 2 },
      );

      assert.deepEqual(
        [one.status, two.status].toSorted((a, b) => a - b),
        [200, 409],
      );
      const current = one.status === 200 ? first : second;
      assert.match((yield* reader.client.readSession({ session })).session, { project: current });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, late] = yield* overlapWrites(
          sql`select purge_codex_session(owner,session) from history_sessions where session=${session}`,
          post(path, owner, { ...move, from: current, project }),
        );

        assert.equal(late.status, 409);
      }).pipe(Effect.provide(database));
      assert.deepEqual(yield* reader.client.historyUsage(), []);
      assert.equal((yield* history.position(machineId, key))._tag, "Held");
    }),
  ),
);

const readyToMove = Effect.gen(function* () {
  const {
    history,
    machineId,
    key,
    position,
    owner,
    reader,
    post,
    project,
    create,
    database,
    editor,
  } = yield* setup;

  const destination = randomUUID();
  yield* create(destination, editor.client, "remote:example.test/destination");
  const { session } = key;
  yield* history.append(machineId, { ...key, position, target: 1, pieces: [header] });
  const move = { _tag: "Move", session, from: project, project: destination } as const;

  return { owner, post, reader, move, database };
});

test(
  "a dashboard session being revoked cannot move a recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, post, reader, move, database } = yield* readyToMove;
      const { session, from: project } = move;

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(sql`delete from dashboard_sessions`, post(path, owner, move)),
      ).pipe(Effect.provide(database));

      assert.equal(reply.status, 403);
      assert.match((yield* reader.client.readSession({ session })).session, { project });
    }),
  ),
);

test(
  "signing out waits for a move that is already waiting for the recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, post, reader, move, database } = yield* readyToMove;
      const { session, project: destination } = move;

      const startLogout = yield* Deferred.make<void>();

      const logout = yield* Deferred.await(startLogout).pipe(
        Effect.andThen(post("/auth/logout", owner, {})),
        Effect.forkScoped,
      );

      const [, moved] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select 1 from history_sessions where session=${session} for update`,
          post(path, owner, move),
          Effect.gen(function* () {
            yield* Deferred.succeed(startLogout, undefined);

            const waiting = yield* Effect.race(
              Fiber.await(logout).pipe(Effect.as(false)),
              sql`select 1 from pg_locks move join pg_locks logout
                on move.pid = any(pg_blocking_pids(logout.pid))
                where not move.granted and not logout.granted
                  and pg_backend_pid() = any(pg_blocking_pids(move.pid))`.pipe(
                Effect.repeat({ until: (locks) => locks.length > 0 }),
                Effect.as(true),
              ),
            );

            assert(waiting);
          }),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(moved.status, 200);
      assert.equal((yield* Fiber.join(logout)).status, 204);
      assert.equal((yield* post(path, owner, move)).status, 403);
      assert.match((yield* reader.client.readSession({ session })).session, {
        project: destination,
      });
    }).pipe(Effect.scoped),
  ),
);

test(
  "Executor Activity references stay with the result across session windows",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const first = "call_0123456789abcd";
      const second = "call_efghjkmnpqrstv";
      const other = "call_0123456789wxyz";
      const failure = { name: "pond.level", outcome: "failure", reference: first };

      const result = JSON.stringify({
        execution: {
          ok: true,
          value: { reference: other, text: "x".repeat(8200) },
          toolCalls: [
            { ...failure, outcome: "success", reference: other },
            failure,
            { ...failure, reference: "call_0123456789abci" },
            { ...failure, outcome: "interrupted", reference: second },
            failure,
          ],
        },
        status: "completed",
        unavailableApps: [],
      });

      const body = "Wall time: 0.0044 seconds\nOutput:\n" + result + "\n[omitted]\n[omitted]";
      const output = line({ ...common, kind: "result", call: "pond", body });

      const pieces = [
        header,
        line({ ...common, kind: "call", call: "pond", name: "pond", body: "level" }),
        output.slice(0, 4000),
        output.slice(4000, 8000),
        output.slice(8000),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        pieces,
        target: pieces.length,
      });

      assert.equal(saved._tag, "Position");

      const read = { session: key.session };
      const page = yield* reader.client.readSession(read);
      assert.match(page.events[2], {
        counterpart: 1,
        executorCalls: [first, second],
        event: { body },
      });
      const start = yield* reader.client.readSession({ ...read, window: "latest" });
      assert.match(start.events[2], {
        executorCalls: [first, second],
        event: { body: body.slice(0, 8192) },
      });
      assert.notContains(JSON.stringify(start), "x".repeat(8192));
      const hit = (yield* reader.client.searchHistory({ text: second })).hits[0];
      assert(hit && hit.offset > 8192);

      const tail = yield* reader.client.readSession({
        ...read,
        from: hit.ordinal,
        window: { ordinal: hit.ordinal, offset: hit.offset },
      });

      assert.match(tail.events, [
        { counterpart: 1, executorCalls: [first, second], event: { body: body.slice(hit.offset) } },
      ]);
    }),
  ),
);

test(
  "only completed Executor results identify calls, even when the request is missing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const reference = "call_0123456789abcd";

      const execution = {
        ok: false,
        error: {
          kind: "ToolFailure",
          message: "Level unavailable",
          callLog: { reference, note: "Check Activity" },
          response: { reference: "a".repeat(32) },
        },
        toolCalls: [],
      };

      const complete = { status: "completed", execution, unavailableApps: [] };
      const text = JSON.stringify(complete);

      const output = (body: string) =>
        line({ ...common, kind: "result", call: randomUUID(), body });

      const pieces = [
        header,
        output(text),
        line({ ...common, kind: "assistant", body: text }),
        output(JSON.stringify({ ...complete, status: "approval-required" })),
        output(text + "\n" + text),
        output(text.slice(0, -1)),
        output("Exit code: 0\nWall time: 0.1000 seconds\nOutput:\n" + text),
        output(text + "\n[redacted]"),
        output(
          JSON.stringify({
            ...complete,
            execution: { ...execution, error: { callLog: execution.error.callLog } },
          }),
        ),
        output(
          JSON.stringify({
            ...complete,
            execution: { ...execution, error: { ...execution.error, callLog: { reference } } },
          }),
        ),
        output(
          JSON.stringify({
            ...complete,
            execution: {
              ok: true,
              toolCalls: [{ name: "pond.level", outcome: "failure", reference }],
            },
          }),
        ),
        output("[redacted]"),
        output(
          JSON.stringify({ ...complete, execution: { ok: true, value: complete, toolCalls: [] } }),
        ),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        pieces,
        target: pieces.length,
      });

      assert.equal(saved._tag, "Position");

      const page = yield* reader.client.readSession({ session: key.session, window: "latest" });
      assert.match(page.events[1], { counterpart: "missing", executorCalls: [reference] });
      assert.deepEqual(
        page.events.filter((entry) => "executorCalls" in entry).map((entry) => entry.ordinal),
        [1],
      );
    }),
  ),
);

test(
  "a session pairs parallel calls across pages until the log repeats a call ID",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const result = (id: string) => line({ ...common, kind: "result", call: id, body: "Failed" });
      const other = line({ ...common, kind: "call", call: "two", name: "list", body: "src" });

      const copied = yield* history.append(machineId, {
        ...key,
        session: randomUUID(),
        position,
        target: 3,
        pieces: [header, call, result("one")],
      });

      assert.equal(copied._tag, "Position");

      const pieces = [
        header,
        call,
        other,
        result("two"),
        ...Array.from({ length: 20 }, () => correction),
        result("one"),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: pieces.length,
        pieces,
      });

      assert(saved._tag === "Position");
      const read = { session: key.session };
      const start = { ...read, window: { ordinal: 1, offset: 0 } };
      const first = yield* reader.client.readSession(start);
      assert.equal(first.events[0]?.counterpart, undefined);
      assert.equal(first.events[1]?.counterpart, 24);
      assert.equal(first.events[2]?.counterpart, 3);
      assert.equal(first.events[3]?.counterpart, 2);

      const tail = yield* reader.client.readSession({ ...read, from: 24 });
      assert.match(tail.events, [{ ordinal: 24, counterpart: 1 }]);

      const appended = yield* history.append(machineId, {
        ...key,
        position: saved.position,
        target: 27,
        pieces: [result("one"), other],
      });

      assert.equal(appended._tag, "Position");
      const changed = yield* reader.client.readSession(start);
      assert.equal(changed.events[1]?.counterpart, "ambiguous");
      assert.equal(changed.events[3]?.counterpart, "ambiguous");
    }),
  ),
);

test(
  "a result before its call or with no recorded call has no link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 6,
        pieces: [
          header,
          line({ ...common, kind: "result", call: "zero", body: "Output" }),
          line({ ...common, kind: "result", call: "one", body: "Failed" }),
          call,
          line({ ...common, kind: "result", call: "two", body: "First" }),
          line({ ...common, kind: "result", call: "two", body: "Second" }),
        ],
      });

      assert.equal(saved._tag, "Position");
      const page = yield* reader.client.readSession({ session: key.session, window: "latest" });
      assert.equal(page.events[1]?.counterpart, "missing");
      assert.equal(page.events[2]?.counterpart, "ambiguous");
      assert.equal(page.events[3]?.counterpart, "ambiguous");
      assert.equal(page.events[4]?.counterpart, "ambiguous");
      assert.equal(page.events[5]?.counterpart, "ambiguous");
    }),
  ),
);

test(
  "session previews skip Codex setup while keeping the original text searchable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, project, reader, key, position } = yield* setup;
      const instructions = `# AGENTS.md instructions for ${folder}\n\n<INSTRUCTIONS>\nUse pnpm.\n</INSTRUCTIONS>`;
      const redacted = `# AGENTS.md instructions for ${folder}\n\n<INSTRUCTIONS>\n[redacted]`;
      const environment = `<environment_context>\n<cwd>${folder}</cwd>\n</environment_context>`;
      const question = "<environment_context> is in my history. Where does it come from?";

      for (const setupMessage of [
        instructions + "\n" + environment,
        instructions,
        environment,
        redacted,
      ]) {
        const saved = yield* history.append(machineId, {
          ...key,
          session: randomUUID(),
          position,
          target: 3,
          pieces: [
            header,
            line({ ...common, kind: "user", body: setupMessage }),
            line({ ...common, kind: "user", body: question }),
          ],
        });

        assert.equal(saved._tag, "Position");
      }

      const list = yield* reader.client.listSessions({ project });
      assert.deepEqual(
        list.sessions.map((item) => item.preview),
        [question, question, question, question],
      );
      assert(list.sessions[0]);

      const opened = yield* reader.client.readSession({
        session: list.sessions[0].session,
        window: "latest",
      });

      assert.match(opened.events[0], { ordinal: 0, event: { kind: "session", body: folder } });
      const setupHits = yield* reader.client.searchHistory({ text: "Use pnpm." });
      assert.equal(setupHits.hits.length, 2);
    }),
  ),
);

const hideNewerSession = Effect.fnUntraced(function* (hub: Effect.Success<typeof setup>) {
  const { history, machineId, owner, reader, key, position, project, create, post } = hub;
  const session = SessionId.make(randomUUID());
  const later = line({ ...common, kind: "session", body: folder, at: "2026-09-13T00:00:00Z" });

  const result = yield* history.append(machineId, {
    ...key,
    session,
    position,
    target: 2,
    pieces: [later, call],
  });

  assert.equal(result._tag, "Position");
  const other = randomUUID();
  yield* create(other);
  const move = { _tag: "Move", session, from: project, project: other };
  assert.equal((yield* post(path, owner, move)).status, 200);
  assert.equal((yield* post(path, owner, { ...move, from: other, project })).status, 200);

  const limit = {
    _tag: "Update",
    id: reader.id,
    revision: 2,
    label: "Planner",
    projects: [project],
    historyRead: true,
  };

  assert.equal((yield* post("/rpc/projects/grants", owner, limit)).status, 200);
});

test(
  "session pages use recorded starts and keep their place when the last item is purged",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, project, key, position, owner, reader, post, signIn } = hub;

      const latest = "2026-09-12T01:23:45.678Z";
      const start = line({ ...common, at: latest, kind: "session", body: folder });

      const append = (session: string, piece: string) =>
        history.append(machineId, { ...key, session, position, target: 1, pieces: [piece] });

      assert.equal((yield* append(key.session, start))._tag, "Position");

      const sameDay = line({
        ...common,
        at: "2026-09-10T11:35:00.000Z",
        kind: "session",
        body: folder,
      });

      const ids = Array.from({ length: 21 }, () => SessionId.make(randomUUID()));

      for (const id of ids) {
        assert.equal((yield* append(id, sameDay))._tag, "Position");
      }

      const undated = Array.from({ length: 20 }, () => SessionId.make(randomUUID()));
      const partial = SessionId.make(randomUUID());

      for (const id of undated) {
        assert.equal((yield* append(id, header))._tag, "Position");
      }

      assert.equal((yield* append(partial, header.slice(0, 8)))._tag, "Position");
      yield* hideNewerSession(hub);
      const list = { _tag: "Sessions", project };
      const first = yield* reader.client.listSessions({ project });
      assert.equal(first.sessions.length, 20);
      assert.match(first.sessions[0], { session: key.session, startedAt: latest });
      assert(first.before);
      const boundary = first.sessions.at(-1);
      assert(boundary);
      assert.equal(
        (yield* post(path, owner, { _tag: "Purge", session: boundary.session })).status,
        200,
      );
      const second = yield* reader.client.listSessions({ project, before: first.before });
      assert(second.before);
      assert.equal(second.sessions.at(-1)?.startedAt, null);
      const third = yield* reader.client.listSessions({ project, before: second.before });
      assert.equal(third.before, null);
      const all = [...first.sessions, ...second.sessions, ...third.sessions];
      assert.deepEqual(
        all.map(({ session }) => session).toSorted(),
        [key.session, ...ids, ...undated, partial].toSorted(),
      );
      assert(all.slice(1 + ids.length).every((item) => item.startedAt === null));
      assert.match(
        all.find((item) => item.session === partial),
        { startedAt: null, incomplete: true },
      );

      for (const item of third.sessions) {
        assert.equal(
          (yield* post(path, owner, { _tag: "Purge", session: item.session })).status,
          200,
        );
      }

      const lastPage = yield* reader.client.listSessions({ project, before: first.before });
      assert.deepEqual(lastPage, { sessions: second.sessions, before: null });
      const other = yield* signIn("other");

      for (const response of [
        yield* post(path, other, list),
        yield* post(path, owner, { ...list, project: randomUUID() }),
      ]) {
        assert.deepEqual(yield* Effect.promise(() => response.json()), {
          sessions: [],
          before: null,
        });
      }
    }),
  ),
);

test(
  "only explicitly permitted readers see complete results and deduplicated usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        owner,
        editor,
        reader,
        post,
        key,
        position,
        signIn,
        grant,
        permit,
      } = yield* setup;

      const other = yield* signIn("other");
      const stranger = yield* grant(other, "edit");
      const text = "Result_50%\\end.ts";
      const search = { text };
      const read = { session: key.session };

      const start = {
        ...key,
        position,
        target: 6,
        pieces: [
          header,
          call,
          '{"kind":"result","call":"one","at":null,"turn":null,"model":null,"body":"',
        ],
      };

      assert.equal((yield* history.append(MachineId.make(randomUUID()), start))._tag, "Denied");
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");
      assert.deepEqual(yield* history.append(machineId, start), first);
      let checkpoint = first.position;

      for (let index = 0; index < 10; index++) {
        const part = yield* history.append(machineId, {
          ...start,
          position: checkpoint,
          pieces: ["🦋line ".repeat(400), "🦋line ".repeat(400)],
        });

        assert(part._tag === "Position");
        checkpoint = part.position;
      }

      const partial = yield* history.append(machineId, {
        ...start,
        position: checkpoint,
        pieces: ["Result_"],
      });

      assert(partial._tag === "Position");
      assert.deepEqual((yield* reader.client.searchHistory({ text: "line" })).hits, []);
      const pending = yield* reader.client.readSession(read);
      assert.equal(pending.session.incomplete, true);
      assert.equal(pending.events[1]?.counterpart, "missing");

      const finish = {
        ...start,
        position: partial.position,
        pieces: ['50%\\\\end.ts"}\n', correction, usage, usage],
      };

      const done = yield* history.append(machineId, finish);
      assert(done._tag === "Position");
      assert.deepEqual(yield* history.append(machineId, finish), done);
      assert.equal((yield* Effect.flip(editor.client.searchHistory(search))).reason, "Denied");
      assert.equal((yield* post(path, other, permit)).status, 403);
      assert.equal((yield* post(path, other, { ...permit, grant: stranger.id })).status, 200);
      assert.deepEqual((yield* stranger.client.searchHistory(search)).hits, []);
      assert.equal((yield* Effect.flip(stranger.client.readSession(read))).reason, "Denied");
      const hits = yield* reader.client.searchHistory(search);
      assert.match(hits.hits, [{ ordinal: 2, session: key.session, incomplete: false }]);
      const offset = hits.hits[0]?.offset;
      assert.equal(offset, 48000);

      const windowed = yield* reader.client.readSession({
        ...read,
        window: { ordinal: 2, offset: 47999 },
      });

      assert.match(windowed.events[2], {
        counterpart: 1,
        length: 48000 + text.length,
        event: { body: " " + text },
      });

      const beginning = yield* reader.client.readSession({
        ...read,
        window: { ordinal: 2, offset: 0 },
      });

      const event = beginning.events[2]?.event;
      assert(event?.kind === "result");
      assert.equal(Array.from(event.body).length, 8192);
      assert.deepEqual((yield* reader.client.searchHistory({ text: "ResultX50" })).hits, []);
      const page = yield* reader.client.readSession(read);
      assert.equal(page.events[1]?.counterpart, 2);
      assert.match(page.events[1]?.event, { kind: "call", call: "one" });
      assert.match(page.events[2]?.event, {
        kind: "result",
        call: "one",
        body: "🦋line ".repeat(8000) + text,
      });
      assert.match(page.events[3]?.event, {
        kind: "assistant",
        body: "Corrected to revision two.",
      });
      assert.deepEqual(page.usage, { ...counts, unresolved: 0 });
      assert.equal((yield* post(path, owner, { ...permit, read: false })).status, 200);
      assert.equal((yield* Effect.flip(reader.client.readSession(read))).reason, "Denied");
    }),
  ),
);

test(
  "an invalid batch rolls back, stopping retains history and purge blocks a second source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, owner, reader, post, key, position, approve, create } =
        yield* setup;

      const legacy = { source: key.source, session: key.session };
      assert.equal((yield* history.position(machineId, legacy))._tag, "Denied");
      assert.equal(
        (yield* history.append(machineId, {
          ...legacy,
          position,
          target: 2,
          pieces: [header, call],
        }))._tag,
        "Denied",
      );
      const start = { ...key, position, target: 2, pieces: [header, call] };
      assert.equal(
        (yield* history.append(machineId, { ...start, pieces: [header, "invalid\n"] }))._tag,
        "Held",
      );
      assert.deepEqual(yield* history.position(machineId, key), { _tag: "Position", position });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
      assert.equal((yield* post(path, owner, { _tag: "Stop", source: key.source })).status, 200);
      assert.equal((yield* history.append(machineId, start))._tag, "Denied");
      const search = { text: "--revision=1" };
      assert.equal((yield* reader.client.searchHistory(search)).hits.length, 1);
      assert.equal((yield* post(path, owner, { _tag: "Purge", session: key.session })).status, 200);
      const second = yield* post(path, owner, approve);

      const { source } = yield* decodeApproval(yield* Effect.promise(() => second.json()));

      assert.equal((yield* history.append(machineId, { ...start, source }))._tag, "Held");
      assert.deepEqual((yield* reader.client.searchHistory(search)).hits, []);
      yield* create(randomUUID());
      assert.equal((yield* post(path, owner, approve)).status, 403);
      assert.equal(yield* history.source(machineId, { source }), null);
    }),
  ),
);

test(
  "an unrelated project cannot make a saved source available after its project disappears",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* setup;
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sources set project=${randomUUID()}, folder='/older' where id=${key.source}`,
      ).pipe(Effect.provide(database));

      assert.equal(yield* history.source(machineId, { source: key.source }), null);
    }),
  ),
);

test(
  "stopping an import while the agent waits for checkouts withholds the source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* setup;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, source] = yield* overlapWrites(
          sql`lock table checkouts in access exclusive mode`,
          history.source(machineId, { source: key.source }),
          sql`update history_sources set active=false where id=${key.source}`,
        );

        assert.equal(source, null);
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "revoking a source or grant before a waiting request commits blocks it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position, database } = yield* setup;
      const start = { ...key, position, target: 2, pieces: [header, call] };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, append] = yield* overlapWrites(
          sql`update history_sources set active=false where id=${key.source}`,
          history.append(machineId, start),
        );

        assert.equal(append._tag, "Denied");
        const search = { text: "revision" };
        assert.deepEqual((yield* reader.client.searchHistory(search)).hits, []);

        const [, error] = yield* overlapWrites(
          sql`delete from project_grants where id=${reader.id}`,
          Effect.flip(reader.client.searchHistory(search)),
        );

        assert.equal(error.reason, "Denied");
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a permitted reader can page repeated hits and events without recounting usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, reader, key, position, project } = hub;

      const direct = line({
        ...common,
        kind: "usage",
        last: counts,
        total: null,
        request: "request-one",
      });

      const missing = line({ ...common, kind: "usage", last: counts, total: null, request: null });
      const pieces = [header, ...Array.from({ length: 51 }, () => call), direct, direct, missing];
      const start = { ...key, position, target: pieces.length, pieces };
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
      const search = { text: "--revision=1", project };
      assert.deepEqual(
        (yield* reader.client.searchHistory({ ...search, project: randomUUID() })).hits,
        [],
      );
      yield* hideNewerSession(hub);
      const hits = yield* reader.client.searchHistory(search);
      assert.equal(hits.hits.length, 50);
      assert.match(hits.hits[0], { session: key.session, ordinal: 51 });
      assert(hits.before);
      const rest = yield* reader.client.searchHistory({ ...search, before: hits.before });
      assert.match(rest, { hits: [{ ordinal: 1 }], before: null });
      const page = yield* reader.client.readSession({ session: key.session });
      assert.equal(page.from, 50);
      const more = yield* reader.client.readSession({ session: key.session, from: 50 });
      assert.match(yield* reader.client.historyUsage(), [{ ...counts, unresolved: 1 }]);
      assert.equal(more.from, null);
      assert.deepEqual(
        more.events.map((e) => e.ordinal),
        [50, 51, 52, 53, 54],
      );
      assert.deepEqual(page.usage, { ...counts, unresolved: 1 });
      assert.deepEqual(more.usage, page.usage);
    }),
  ),
);

test(
  "a failed import and search keep conversation data out of replies and exported traces",
  liveEffect(() =>
    Effect.gen(function* () {
      const { tracing, bodies } = yield* traceReceiver;

      const invalidTrace = Tracer.externalSpan({
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "1234567890abcdef",
      });

      yield* Effect.gen(function* () {
        const { history, machineId, reader, key, position, database, owner, post, url } =
          yield* setup;

        const text = "synthetic-private-fault";

        for (const headers of [
          { "content-type": "text/plain" },
          { "content-type": "application/json", origin: "https://synthetic-private.invalid" },
        ]) {
          const refused = yield* Effect.promise((signal) =>
            fetch(url + path, { method: "POST", headers, body: text, signal }),
          );

          assert.equal(refused.status, 403);
        }

        assert.match(yield* history.source(machineId, { source: key.source }), { folder });
        assert.equal(yield* history.source(machineId, { source: randomUUID() }), null);
        assert.deepEqual(
          yield* history
            .source(machineId, { source: "AAAA1111-AAAA-4000-8000-111111111111" })
            .pipe(Effect.withParentSpan(invalidTrace)),
          { _tag: "Unavailable" },
        );

        const start = {
          ...key,
          position,
          target: 3,
          pieces: [
            header,
            line({ ...common, kind: "user", body: text }),
            line({ ...common, kind: "result", call: "one", body: "synthetic-private-output" }),
          ],
        };

        assert.equal(
          (yield* post(path, owner, { _tag: "Search", text, before: "synthetic-private-cursor" }))
            .status,
          400,
        );
        assert.deepEqual(
          yield* history.append(machineId, { ...start, pieces: ["synthetic-private-invalid\n"] }),
          { _tag: "Held" },
        );
        assert.equal((yield* history.append(machineId, start))._tag, "Position");
        assert.match(
          (yield* reader.client.searchHistory({ text: "synthetic-private-output" })).hits,
          [{ ordinal: 2 }],
        );
        yield* reader.client.listSessions({});
        yield* reader.client.readSession({ session: key.session });
        yield* reader.client.historyUsage();
        const next = { ...start, session: randomUUID() };
        yield* SqlClient.SqlClient.use((sql) => sql`drop table history_events`).pipe(
          Effect.provide(database),
        );
        assert.deepEqual(yield* history.append(machineId, next), { _tag: "Unavailable" });
        assert.deepEqual(yield* history.position(machineId, { ...key, session: next.session }), {
          _tag: "Position",
          position,
        });
        const error = yield* Effect.flip(reader.client.searchHistory({ text }));
        assert.equal(error.reason, "Unavailable");
        assert.notContains(JSON.stringify(error), text);
        yield* SqlClient.SqlClient.use(
          (sql) => sql`update history_sources set repository='' where id=${key.source}`,
        ).pipe(Effect.provide(database));
        assert.deepEqual(yield* history.source(machineId, { source: key.source }), {
          _tag: "Unavailable",
        });
      }).pipe(Effect.scoped, Effect.provide(tracing));
      const body = bodies.join("");
      assert.contains(body, "Projects.operation");
      const spans = readSpans(bodies);
      const names = spans.map((span) => span.name);

      for (const name of [
        "History.source",
        "History.source.Denied",
        "History.source.Unavailable",
        "History.position",
        "History.append",
        "History.append.Held",
        "History.append.Unavailable",
        "History.Sessions",
        "History.Search",
        "History.Session",
        "History.Usage",
        "History.request.Invalid",
        "History.Search.Unavailable",
      ]) {
        assert.contains(names, name);
      }

      assert.deepEqual(
        spans
          .filter((span) => span.name === "History.request.Denied")
          .map((span) => span.status.code),
        [2, 2],
      );
      assert.equal(
        spans.find((span) => span.traceId === invalidTrace.traceId)?.name,
        "History.source.Invalid",
      );
      assert.equal(spans.find((span) => span.name === "History.Search")?.parentSpanId, undefined);
      const append = spans.find((span) => span.name === "History.append");
      assert(append);
      assert(
        spans.some(
          (span) =>
            span.name === "History.transaction" &&
            span.parentSpanId === append.spanId &&
            span.traceId === append.traceId,
        ),
      );
      assert.equal(
        spans.find((span) => span.name === "History.Search.Unavailable")?.status.code,
        2,
      );
      assert(!/synthetic-private|private-path|exception|stacktrace|Bearer|token_hash/.test(body));
    }),
  ),
);

test(
  "a shorter archive cannot hide an interrupted import's missing records",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const start = { ...key, position, target: 4, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      const resumed = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: [correction],
        target: 3,
      });

      assert(resumed._tag === "Position");
      const read = { session: key.session };
      const totals = reader.client.historyUsage();
      assert.match(yield* totals, [{ unknown: 1, input: null, incomplete: 1 }]);
      assert.equal((yield* reader.client.readSession(read)).session.incomplete, true);
      assert.match((yield* reader.client.searchHistory({ text: "revision two" })).hits, [
        { incomplete: true },
      ]);
      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: resumed.position,
          pieces: [usage],
        }))._tag,
        "Position",
      );
      assert.equal((yield* reader.client.readSession(read)).session.incomplete, false);
      assert.match(yield* totals, [{ ...counts, unknown: 0, incomplete: 0 }]);
    }),
  ),
);

test(
  "an escaped NUL or broken surrogate in metadata leaves the session readable at the previous position",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;
      const start = { ...key, position, target: 3, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      for (const invalid of [{ model: "bad\0model" }, { at: "\ud800" }]) {
        const piece = line({ ...common, ...invalid, kind: "assistant", body: "unreadable" });
        assert.equal(
          (yield* history.append(machineId, {
            ...start,
            position: first.position,
            pieces: [piece],
          }))._tag,
          "Held",
        );
      }

      assert.deepEqual(yield* history.position(machineId, key), first);
      assert.equal((yield* reader.client.readSession({ session: key.session })).events.length, 2);
    }),
  ),
);

test(
  "a newly discovered nested checkout can be imported only with its own approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, checkouts, machineId, key, create, editor, owner, post, approve } =
        yield* setup;

      const [parent] = yield* checkouts.all;
      assert(parent);
      const nested = folder + "/admin";
      yield* checkouts.apply({
        machineId,
        changed: [
          {
            ...parent.checkout,
            identity: { _tag: "Remote", host: "example.test", path: "admin" },
            path: nested,
            directoryName: "admin",
          },
        ],
        removedPaths: [],
      });

      const source = yield* history.source(machineId, { source: key.source });
      assert(source && "conflicts" in source);
      assert.deepEqual(source.conflicts, [nested]);

      const project = randomUUID();
      yield* create(project, editor.client, "remote:example.test/admin");

      const child = yield* post(path, owner, {
        ...approve,
        project,
        folder: nested,
        repository: "remote:example.test/admin",
      });

      assert.equal(child.status, 200);
      const approved = yield* history.source(machineId, yield* Effect.promise(() => child.json()));
      assert(approved && "folder" in approved);
      assert.equal(approved.folder, nested);
      assert.equal(approved.project, project);
    }),
  ),
);

test(
  "a purge receipt for a session absent from the backup blocks its first upload",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, owner, post, key, position, signIn, reader } = yield* setup;
      const purge = { _tag: "Purge", session: key.session };
      const count = { _tag: "PurgeCount" };
      const before = yield* post(path, owner, count);
      assert.equal(before.status, 200);
      assert.equal(yield* Effect.promise(() => before.json()), 0);
      const first = yield* post(path, owner, purge);
      const retry = yield* post(path, owner, purge);
      assert.equal(first.status, 200);
      const receipt = yield* Effect.promise(() => first.json());
      assert.deepEqual(yield* Effect.promise(() => retry.json()), receipt);
      const recovered = yield* post(path, owner, { _tag: "Receipts" });
      assert.equal(recovered.status, 200);
      assert.deepEqual(yield* Effect.promise(() => recovered.json()), [receipt]);
      assert.equal((yield* Effect.flip(reader.client.historyReceipts)).reason, "Denied");
      assert.equal((yield* Effect.flip(reader.client.purgeCount)).reason, "Denied");
      const after = yield* post(path, owner, count);
      assert.equal(yield* Effect.promise(() => after.json()), 1);
      const secondOwner = yield* signIn("other");
      const other = yield* post(path, secondOwner, { _tag: "Receipts" });
      assert.deepEqual(yield* Effect.promise(() => other.json()), []);
      const unchanged = yield* post(path, secondOwner, count);
      assert.equal(yield* Effect.promise(() => unchanged.json()), 0);

      const start = { ...key, position, target: 1, pieces: [header] };
      assert.equal((yield* history.append(machineId, start))._tag, "Held");
      assert.equal(
        (yield* history.append(machineId, { ...start, session: randomUUID() }))._tag,
        "Position",
      );
    }),
  ),
);

test(
  "retrying an approval returns the same source so stopping it closes access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, post, machineId, key, owner, approve } = yield* setup;
      const retry = yield* post(path, owner, approve);
      assert.deepEqual(yield* Effect.promise(() => retry.json()), { source: key.source });
      assert.equal((yield* post(path, owner, { _tag: "Stop", source: key.source })).status, 200);
      assert.equal(yield* history.source(machineId, { source: key.source }), null);
      const next = yield* post(path, owner, approve);

      const { source } = yield* decodeApproval(yield* Effect.promise(() => next.json()));

      assert.notEqual(source, key.source);
    }),
  ),
);

test(
  "deleting an account erases only that owner's copy of an imported session",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        post,
        signIn,
        grant,
        history,
        machineId,
        key,
        position,
        reader,
        users,
        database,
        approve,
        create,
      } = yield* setup;

      const other = yield* signIn("other");
      const otherGrant = yield* grant(other, "edit");
      const project = randomUUID();
      yield* create(project, otherGrant.client);
      const response = yield* post(path, other, { ...approve, project });

      const { source } = yield* decodeApproval(yield* Effect.promise(() => response.json()));

      assert.equal(
        (yield* post(path, other, { _tag: "Permit", grant: otherGrant.id, read: true })).status,
        200,
      );
      const original = yield* history.source(machineId, { source: key.source });
      assert(original && "owner" in original);

      const copy = (cwd: string, prompt: string, event: string) => [
        line({ ...common, kind: "session", body: cwd }),
        line({ ...common, kind: "user", body: prompt }),
        event,
        "unfinished",
      ];

      const start = { ...key, position, target: 4, pieces: copy(folder, "Which pump?", usage) };
      const otherFolder = folder + "/tools";
      const second = { ...start, source, pieces: copy(otherFolder, "Which lid?", correction) };

      assert.equal((yield* history.append(machineId, start))._tag, "Position");
      assert.equal((yield* history.append(machineId, second))._tag, "Position");
      assert.match((yield* reader.client.listSessions({})).sessions, [
        { session: key.session, folder, preview: "Which pump?" },
      ]);
      assert.match((yield* otherGrant.client.listSessions({})).sessions, [
        { session: key.session, folder: otherFolder, preview: "Which lid?" },
      ]);
      const read = { session: key.session };
      assert.equal((yield* reader.client.readSession(read)).events.length, 3);
      assert.match(yield* reader.client.historyUsage(), [{ ...counts, unknown: 0 }]);
      const secondUsage = otherGrant.client.historyUsage();
      assert.match(yield* secondUsage, [{ project, input: null, unknown: 1 }]);
      yield* users.remove(original.owner);
      assert.equal((yield* Effect.flip(reader.client.readSession(read))).reason, "Denied");
      assert.equal(yield* history.source(machineId, { source: key.source }), null);
      assert.equal((yield* otherGrant.client.readSession(read)).events.length, 3);
      assert.match(yield* secondUsage, [{ project, input: null, unknown: 1 }]);

      const retained = yield* SqlClient.SqlClient.use(
        (sql) => sql`
   select 1 from history_sessions where owner=${original.owner}
   union all select 1 from history_parts where owner=${original.owner}
   union all select 1 from history_events where owner=${original.owner}
 `,
      ).pipe(Effect.provide(database));

      assert.deepEqual(retained, []);
    }),
  ),
);

test(
  "an identical first batch from a longer copy leaves a visible gap until it finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, post, owner } = yield* setup;

      const start = {
        ...key,
        position,
        target: 64,
        pieces: [header, ...Array.from({ length: 63 }, () => call)],
      };

      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");
      const totals = reader.client.historyUsage();
      assert.match(yield* totals, [{ incomplete: 0, input: null }]);
      assert.deepEqual(yield* history.append(machineId, { ...start, target: 65 }), first);
      assert.match(yield* totals, [{ incomplete: 1, input: null }]);
      const read = { session: key.session };
      assert.equal((yield* reader.client.readSession(read)).session.incomplete, true);
      const latest = { ...read, window: "latest" } as const;
      const current = yield* reader.client.readSession(latest);
      assert.equal(current.events[0]?.ordinal, 44);
      assert.equal(current.from, null);
      assert.equal((yield* post(path, owner, { _tag: "Session", ...latest, from: 0 })).status, 400);
      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: first.position,
          target: 65,
          pieces: [correction],
        }))._tag,
        "Position",
      );
      assert.equal((yield* reader.client.readSession(read)).session.incomplete, false);
      assert.match(yield* totals, [{ incomplete: 0, input: null }]);
      const page = yield* reader.client.readSession(latest);
      assert.equal(page.events[0]?.ordinal, 45);
      assert.match(page.events.at(-1), {
        ordinal: 64,
        length: 26,
        event: { kind: "assistant", body: "Corrected to revision two." },
      });
      assert.equal(page.from, null);
    }),
  ),
);

test(
  "a usage read during import cannot replace later totals or double count a repeated request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position, project, database } = yield* setup;

      const charge = line({
        ...common,
        kind: "usage",
        last: counts,
        total: counts,
        request: "first",
        model: "swift",
      });

      const second = line({
        ...common,
        kind: "usage",
        last: { input: 12, output: 3, cached: 0, reasoning: 1 },
        total: null,
        request: "second",
        model: "heron",
      });

      const total = { input: 52, output: 23, cached: 12, reasoning: 5 };
      const totals = reader.client.historyUsage({ project });
      const start = { ...key, position, target: 130 };

      const first = yield* history.append(machineId, {
        ...start,
        pieces: [header, charge, ...Array.from({ length: 62 }, () => correction)],
      });

      assert(first._tag === "Position");
      const replied = yield* Deferred.make<void>();

      const [, busy] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select 1 from history_sessions where session=${key.session} for update`,
          totals.pipe(Effect.tap(() => Deferred.succeed(replied, undefined))),
          Effect.gen(function* () {
            assert(yield* Deferred.isDone(replied));
          }),
        ),
      ).pipe(Effect.provide(database));

      assert.match(busy, [
        { ...counts, incomplete: 1, byModel: [{ model: "swift", input: 40, output: 20 }] },
      ]);
      assert.match(yield* totals, [{ ...counts, incomplete: 1 }]);

      const next = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: Array.from({ length: 64 }, () => correction),
      });

      assert(next._tag === "Position");
      const last = { ...start, position: next.position, pieces: [charge, second] };

      const [, during] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`lock table history_sessions in share mode`,
          totals,
          history.append(machineId, last),
        ),
      ).pipe(Effect.provide(database));

      assert.match(during, [{ ...counts, incomplete: 1 }]);
      assert.match(yield* totals, [{ ...total, incomplete: 0, unresolved: 0 }]);
      assert.equal((yield* history.append(machineId, last))._tag, "Position");
      const replay = yield* totals;
      assert.match(replay, [{ ...total, incomplete: 0, unresolved: 0 }]);
      const byModel = replay[0]?.byModel;
      assert(byModel);
      assert.equal(byModel.length, 2);
      assert.match(
        byModel.find((row) => row.model === "swift"),
        { input: 40, output: 20 },
      );
      assert.match(
        byModel.find((row) => row.model === "heron"),
        { input: 12, output: 3 },
      );
    }),
  ),
);

test(
  "project usage counts each session once and distinguishes missing and uncertain observations",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        reader,
        editor,
        key,
        position,
        project,
        post,
        owner,
        signIn,
        permit,
      } = yield* setup;

      const summary = { _tag: "Usage" };
      const missing = { ...key, session: SessionId.make(randomUUID()) };

      const uncertain = line({
        ...common,
        kind: "usage",
        last: counts,
        total: null,
        request: null,
      });

      for (const [session, pieces] of [
        [key.session, [header, call, call, usage, usage]],
        [missing.session, [header, uncertain]],
      ] as const) {
        assert.equal(
          (yield* history.append(machineId, {
            ...key,
            session,
            position,
            pieces,
            target: 5,
          }))._tag,
          "Position",
        );
      }

      const response = yield* post(path, owner, summary);
      assert.equal(response.status, 200);

      const expected = [
        {
          project,
          ...counts,
          sessions: 2,
          incomplete: 1,
          unknown: 1,
          unknownCached: 1,
          unknownReasoning: 1,
          unresolved: 1,
          byModel: [{ model: "swift", input: 40, output: 20 }],
        },
      ];

      assert.deepEqual(yield* Effect.promise(() => response.json()), expected);
      assert.deepEqual(yield* reader.client.historyUsage(), expected);
      assert.equal((yield* Effect.flip(editor.client.historyUsage())).reason, "Denied");
      const other = yield* signIn("other");
      const hidden = yield* post(path, other, summary);
      assert.deepEqual(yield* Effect.promise(() => hidden.json()), []);
      yield* post(path, owner, { ...permit, read: false });
      assert.equal((yield* Effect.flip(reader.client.historyUsage())).reason, "Denied");
      yield* post(path, owner, { _tag: "Purge", session: key.session });
      const after = yield* post(path, owner, summary);
      assert.match(yield* Effect.promise(() => after.json()), [
        {
          project,
          sessions: 1,
          unknown: 1,
          unknownCached: 1,
          unknownReasoning: 1,
          byModel: [],
          input: null,
          cached: null,
          output: null,
          reasoning: null,
        },
      ]);
    }),
  ),
);

test(
  "project totals keep each known token breakdown when other sessions omit it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;

      for (const [id, model, total] of [
        [1, "swift", { ...counts, reasoning: null }],
        [2, null, { ...counts, cached: null }],
        [3, "heron", { ...counts, cached: 0, reasoning: null }],
      ] as const) {
        const observation = line({
          ...common,
          kind: "usage",
          model,
          last: model ? total : null,
          total,
          request: null,
        });

        const session = SessionId.make(`00000000-0000-4000-8000-00000000000${id}`);
        const batch = { ...key, session, position, target: 2, pieces: [header, observation] };
        assert.equal((yield* history.append(machineId, batch))._tag, "Position");
      }

      assert.match(yield* reader.client.historyUsage(), [
        {
          sessions: 3,
          input: 120,
          output: 60,
          cached: 12,
          reasoning: 4,
          unknown: 0,
          unknownCached: 1,
          unknownReasoning: 2,
          byModel: [
            { model: "heron", input: 40, output: 20 },
            { model: "swift", input: 40, output: 20 },
            { model: null, input: 40, output: 20 },
          ],
        },
      ]);
    }),
  ),
);

test(
  "an unrepresentable token sum leaves other metrics and projects readable",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        reader,
        editor,
        key,
        position,
        project,
        post,
        owner,
        scan,
        create,
        approve,
      } = yield* setup;

      const high = { ...counts, input: Number.MAX_SAFE_INTEGER, cached: Number.MAX_SAFE_INTEGER };

      const large = line({
        ...common,
        kind: "usage",
        model: "swift",
        last: high,
        total: high,
        request: null,
      });

      for (const observation of [large, large, usage]) {
        const session = SessionId.make(randomUUID());
        assert.equal(
          (yield* history.append(machineId, {
            ...key,
            session,
            position,
            target: 2,
            pieces: [header, observation],
          }))._tag,
          "Position",
        );
      }

      yield* scan("console");
      const second = randomUUID();
      yield* create(second, editor.client, "remote:example.test/console");

      const response = yield* post(path, owner, {
        ...approve,
        project: second,
        repository: "remote:example.test/console",
      });

      assert.equal(response.status, 200);

      const { source } = yield* decodeApproval(yield* Effect.promise(() => response.json()));

      assert.equal(
        (yield* history.append(machineId, {
          ...key,
          source,
          position,
          target: 2,
          pieces: [header, usage],
        }))._tag,
        "Position",
      );

      const filtered = yield* post(path, owner, { _tag: "Usage", project: second });
      assert.equal(filtered.status, 200);

      const expected = {
        project: second,
        sessions: 1,
        ...counts,
        byModel: [{ model: "swift", input: 40, output: 20 }],
      };

      assert.match(yield* Effect.promise(() => filtered.json()), [expected]);

      const summary = yield* reader.client.historyUsage();
      assert.equal(summary.length, 2);
      assert.match(
        summary.find((row) => row.project === project),
        {
          sessions: 3,
          input: null,
          cached: null,
          output: 60,
          reasoning: 12,
          byModel: [{ model: "swift", input: null, output: 60 }],
        },
      );
      assert.match(
        summary.find((row) => row.project === second),
        expected,
      );
    }),
  ),
);

test(
  "manual folders exclude nested work from an approved source without authorising imports",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, editor, owner, post, approve } = yield* setup;
      const projectId = randomUUID();
      const nested = folder + "/design";
      yield* editor.client.execute({
        _tag: "Create",
        projectId,
        name: "Design",
        commandId: randomUUID(),
      });

      const add = {
        _tag: "AddReference",
        projectId,
        commandId: randomUUID(),
        linkId: randomUUID(),
        target: { _tag: "Folder", machineId, path: nested },
        label: "Designs",
        purpose: "Artwork",
      } as const;

      const before = yield* history.source(machineId, { source: key.source });
      assert(before && "conflicts" in before);
      assert.deepEqual(before.conflicts, []);
      yield* editor.client.execute(add);
      const after = yield* history.source(machineId, { source: key.source });
      assert(after && "conflicts" in after);
      assert.deepEqual(after.conflicts, [nested]);
      assert.equal(
        (yield* post(path, owner, { ...approve, project: projectId, folder: nested })).status,
        403,
      );
      assert.equal((yield* post(path, owner, approve)).status, 409);
      yield* post(path, owner, { _tag: "Stop", source: key.source });
      const fresh = yield* post(path, owner, approve);
      assert.equal(fresh.status, 200);

      const input = yield* decodeApproval(yield* Effect.promise(() => fresh.json()));

      const approved = yield* history.source(machineId, input);
      assert(approved && "conflicts" in approved);
      assert.deepEqual(approved.conflicts, [nested]);
      const alias = "/private-path";
      const aliasId = randomUUID();

      const linked = yield* editor.client.execute({
        ...add,
        commandId: randomUUID(),
        linkId: aliasId,
        target: { ...add.target, path: alias },
      });

      const changed = yield* history.source(machineId, input);
      assert(changed && "conflicts" in changed);
      assert.deepEqual(changed.conflicts, [alias, nested]);
      yield* post(path, owner, { _tag: "Stop", source: input.source });
      const reapproved = yield* post(path, owner, approve);
      const active = yield* Effect.promise(() => reapproved.json());
      yield* editor.client.execute({
        _tag: "RemoveReference",
        projectId,
        commandId: randomUUID(),
        linkId: aliasId,
        revision: linked.revision,
      });
      const retained = yield* history.source(machineId, active);
      assert(retained && "conflicts" in retained);
      assert.deepEqual(retained.conflicts, [alias, nested]);
      assert.equal((yield* post(path, owner, approve)).status, 409);
      yield* editor.client.execute({
        ...add,
        commandId: randomUUID(),
        linkId: randomUUID(),
        target: { ...add.target, path: folder },
      });
      assert.equal(yield* history.source(machineId, active), null);
      assert.equal((yield* post(path, owner, approve)).status, 403);
    }),
  ),
);
