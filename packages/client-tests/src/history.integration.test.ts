import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { DateTime, Effect, Predicate, Schema, Stream, Struct } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import {
  withEarlierClaudeUsage,
  setup,
  header,
  orchard,
  correction,
  line,
  common,
  usage,
  folder,
  tokens,
  usageRead,
} from "@fleetfrog/hub/testHistory";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionList, SessionPage } from "@fleetfrog/protocol/domain/history";
import { HomeLimits } from "@fleetfrog/protocol/domain/limits";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connect, connectToHub, laterHub } from "./testCli.ts";

const decodeEvents = Schema.decodeEffect(
  Schema.fromJsonString(SessionPage.mapFields(Struct.pick(["events", "usage"]))),
);

test(
  "the CLI returns a complete History event larger than a default RPC frame",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, database } = yield* setup;

      const result = yield* history.append(machineId, {
        ...key,
        position,
        target: 2,
        pieces: [header, correction],
      });

      assert.equal(result._tag, "Position");
      const size = 17 * 1024 * 1024;
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_events set body=repeat('-',${size}) where session=${key.session} and ordinal=1`,
      ).pipe(Effect.provide(database));
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(
        cliProcess(["sessions", "show", key.session, "--from", "1"], {
          env: reader.env,
        }),
      );

      const page = yield* decodeEvents(output);
      const first = page.events[0]?.event;
      assert(first?.kind === "assistant");
      assert.equal(first.body.length, size);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

const recordedSession = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, project, key, position } = hub;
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
      line({ ...common, at: "2026-06-03T09:00:00Z", kind: "user", body: question }),
      answer.slice(0, 4000),
      answer.slice(4000, 8000),
      answer.slice(8000),
      usage,
    ],
  });

  assert.equal(saved._tag, "Position");

  yield* hub.usageCounter.countStale;
  yield* hub.describer.describeUnread;
  const top = [{ session: key.session, title: question, project, machine: machineId, tokens: 60 }];

  const expected = {
    total: { cacheHitRate: 0.3 },
    groups: [{ id: project, sessions: 1, ...tokens, cacheHitRate: 0.3 }],
    topSessions: top,
    uncounted: 0,
  };

  return { ...hub, question, text, firstPart, expected };
});

const readOnlyTools = Effect.fnUntraced(function* (env: Record<string, string>) {
  const mcp = yield* connect(env);
  const tools = yield* mcp.listTools();

  return (name: string, args: Schema.JsonObject) => {
    const tool = tools.find((item) => item.name === name);
    assert(tool);
    assert.equal(tool.annotations?.readOnlyHint, true);

    return mcp.callTool({ tool, arguments: args });
  };
});

const mcpHistory = Effect.gen(function* () {
  const hub = yield* recordedSession;

  return { ...hub, query: yield* readOnlyTools(hub.reader.env) };
});

test(
  "MCP titles sessions the same way wherever it names them, and lists what one started",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, key, machineId, project, question, text } = yield* mcpHistory;
      const described = { title: question, startedBy: null };

      const filters = {
        projects: [project, null],
        machines: [machineId],
        agents: ["codex"],
        order: "active",
        activeFrom: "2026-06-03",
        activeTo: "2026-06-03",
        timeZone: "UTC",
        startedBy: null,
        counts: true,
      };

      assert.match((yield* query("sessions-list", filters)).structuredContent, {
        sessions: [{ session: key.session }],
        counts: [{ project, machine: machineId, tool: "codex", sessions: 1 }],
      });
      assert.match(
        (yield* query("sessions-list", { ...filters, agents: ["pi"] })).structuredContent,
        {
          sessions: [],
        },
      );
      assert((yield* query("sessions-list", { ...filters, project })).isError);
      const session = key.session;

      assert.match((yield* query("sessions-outline", { session })).structuredContent, {
        session: described,
        prompts: [{ ordinal: 1, text: question }],
        earlierCopies: [],
        saves: [],
      });
      assert.match(
        (yield* query("sessions-outline", { session, view: "totals" })).structuredContent,
        {
          prompts: [{ ordinal: 1 }],
          started: [],
        },
      );

      assert.match((yield* query("sessions-list", { project })).structuredContent, {
        sessions: [
          { session: key.session, machine: machineId, project, folder, ...described, started: 0 },
        ],
        before: null,
      });
      const checkout = { machine: machineId, folder, repository: "example.test/orchard" };
      assert.match((yield* query("sessions-list", checkout)).structuredContent, {
        sessions: [{ session: key.session }],
      });
      assert.match(
        (yield* query("sessions-list", { ...checkout, repository: "example.test/pond" }))
          .structuredContent,
        { sessions: [] },
      );
      assert.match((yield* query("sessions-search", { text })).structuredContent, {
        hits: [{ session: key.session, ...described }],
      });
      assert.match((yield* query("sessions-show", { session: key.session })).structuredContent, {
        session: { ...described, started: 0 },
      });
      assert.deepEqual(
        (yield* query("sessions-list", { startedBy: key.session })).structuredContent,
        { sessions: [], before: null },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a project search includes the successful shell command for a matching prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, project, callPreparer } = yield* setup;
      const at = "2026-06-03T09:00:00Z";
      const command = "pnpm test filter";

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 4,
        pieces: [
          header,
          line({ ...common, at, kind: "user", body: "Check the pond filter" }),
          line({
            ...common,
            at,
            kind: "call",
            call: "one",
            name: "Bash",
            body: JSON.stringify({ command }),
          }),
          line({ ...common, at, kind: "result", call: "one", body: "Done" }),
        ],
      });

      assert(saved._tag === "Position");
      yield* history.activity(machineId, {
        ...key,
        transcript: saved.position,
        rows: [{ kind: "tool", key: "one", event: 2, outcome: "ok" }],
      });
      yield* callPreparer.prepareStale;
      const query = yield* readOnlyTools(reader.env);
      const text = "pond filter";
      const search = { project, text };
      const initial = (yield* query("sessions-list", search)).structuredContent;
      assert.match(initial, { sessions: [{ session: key.session }] });
      assert(!Predicate.hasProperty(initial, "lastCommand"));
      const before = `2026-06-04T00:00:00.000Z/${key.session}/pending`;
      assert.match(
        (yield* query("sessions-list", { ...search, before, lastCommand: true })).structuredContent,
        {
          lastCommand: {
            session: key.session,
            prompt: 1,
            ordinal: 2,
            summary: command,
            link: `${reader.env.FLEETFROG_HUB_URL}/sessions/${key.session}?at=2&offset=0`,
          },
        },
      );
      const global = (yield* query("sessions-list", { text, lastCommand: true })).structuredContent;
      assert.match(global, { sessions: [{ session: key.session }] });
      assert(!Predicate.hasProperty(global, "lastCommand"));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the installed MCP server and the hub's address offer the same tools and answers",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, key, text } = yield* recordedSession;

      const ask = Effect.fnUntraced(function* (client: Effect.Success<ReturnType<typeof connect>>) {
        const tools = yield* client.listTools();
        const tool = tools.find(({ name }) => name === "sessions-list");
        assert(tool);

        return { tools, found: yield* client.callTool({ tool, arguments: { text } }) };
      });

      const installed = yield* ask(yield* connect(reader.env));
      const hosted = yield* ask(yield* connectToHub(reader.env));
      const link = `${reader.env.FLEETFROG_HUB_URL}/sessions/${key.session}?at=2&offset=8192&length=${text.length}`;
      assert.match(installed.found.structuredContent, { sessions: [{ link }] });
      assert.deepEqual(hosted, installed);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP finds a session by a file it edited, with the step to read and a link to it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, history, machineId, key, reader } = yield* mcpHistory;
      const path = `${folder}/src/lid.ts`;

      const { position: transcript } = yield* history
        .position(machineId, key)
        .pipe(Effect.filterOrFail((found) => found._tag === "Position"));

      const at = "2026-06-03T09:30:00.000Z";

      const saved = yield* history.activity(machineId, {
        ...key,
        transcript,
        rows: [
          {
            kind: "tool",
            key: "lid",
            at,
            event: 2,
            outcome: "ok",
            files: [{ path, added: 4, removed: 1 }],
          },
        ],
      });

      assert.equal(saved._tag, "Position");

      assert.match(
        (yield* query("sessions-outline", { session: key.session, view: "files" }))
          .structuredContent,
        {
          files: [{ path, added: 4, removed: 1, last: { session: key.session, ordinal: 2 } }],
        },
      );
      assert.match((yield* query("sessions-list", { edited: "src/lid.ts" })).structuredContent, {
        sessions: [
          {
            session: key.session,
            machine: machineId,
            tool: "codex",
            edit: { path, at, ordinal: 2 },
            link: `${reader.env.FLEETFROG_HUB_URL}/sessions/${key.session}?at=2&offset=0`,
          },
        ],
      });
      assert.deepEqual(
        (yield* query("sessions-list", { edited: "src/box.ts" })).structuredContent,
        { sessions: [], before: null },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP finds a session by machine, agent, day and text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, key, machineId, text } = yield* mcpHistory;

      const found = Effect.fnUntraced(function* (filters: Schema.JsonObject) {
        const answer = yield* query("sessions-list", filters);
        assert(!answer.isError, JSON.stringify(answer));

        return answer.structuredContent;
      });

      const day = "2026-06-03";
      const started = { from: day, to: day, timeZone: "Australia/Brisbane" };

      assert.match(yield* found({ machine: machineId, agent: "codex", text, ...started }), {
        sessions: [
          {
            session: key.session,
            startedAt: "2026-06-03T09:00:00.000Z",
            activeAt: "2026-06-03T10:00:00.000Z",
            match: { ordinal: 2, offset: 8192 },
          },
        ],
      });

      for (const elsewhere of [
        { machine: randomUUID() },
        { agent: "claude-code" },
        { text: "a red lid" },
        { from: day, timeZone: "Pacific/Midway" },
        { to: "2026-06-02", timeZone: "Australia/Brisbane" },
      ]) {
        assert.deepEqual(yield* found(elsewhere), { sessions: [], before: null });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP search returns the character offset of a hit across import chunks",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, key, text, project } = yield* mcpHistory;

      const words = { text: "blue use" };
      const link = /at=2&offset=8200&length=4$/u;
      assert.match((yield* query("sessions-list", words)).structuredContent, {
        sessions: [{ link, match: { word: "blue" } }],
      });
      assert.match((yield* query("sessions-search", words)).structuredContent, {
        hits: [{ link, word: "blue", offset: 8200 }],
      });

      for (const scope of [{ project }, { session: key.session }]) {
        const search = query("sessions-search", { text, ...scope });
        assert.match((yield* search).structuredContent, {
          hits: [{ session: key.session, ordinal: 2, offset: 8192 }],
        });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a search that is too short says how many characters it needs",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query } = yield* mcpHistory;
      const answer = JSON.stringify(yield* query("sessions-search", { text: "pu" }));
      assert.contains(answer, "Search text needs at least 3 characters.");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP reads a result from the requested offset without session usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, key, text } = yield* mcpHistory;
      const read = query("sessions-show", { session: key.session, from: 2, offset: 8192 });
      const page = (yield* read).structuredContent;
      assert(page);
      assert.match(page, {
        events: [
          { ordinal: 2, event: { body: text } },
          { ordinal: 3, event: { kind: "usage" } },
        ],
      });
      assert(!Object.hasOwn(page, "usage"));
      assert(!Object.hasOwn(page, "reported"));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP bounds the first page and reports the full answer length",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, key, text, firstPart, question } = yield* mcpHistory;
      const page = (yield* query("sessions-show", { session: key.session })).structuredContent;
      assert(page);
      assert.match(page, {
        events: [
          { ordinal: 0, event: { body: folder } },
          { ordinal: 1, event: { body: question } },
          { ordinal: 2, length: 8192 + text.length, event: { body: firstPart } },
          { ordinal: 3 },
        ],
        usage: { ...tokens, reported: true, unresolved: 0 },
      });
      assert(!Object.hasOwn(page, "reported"));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP reports usage and possible gaps only for matching projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* mcpHistory;
      yield* withEarlierClaudeUsage(hub);
      const { query, expected } = hub;
      const { from, to, timeZone } = usageRead;
      const range = { from, to, timeZone };
      const totals = query("usage-show", range);
      const elsewhere = query("usage-show", { ...range, project: null });
      assert.match((yield* elsewhere).structuredContent, {
        total: null,
        groups: [],
        claudeUsageMayBeIncompleteBefore: null,
      });
      const summary = (yield* totals).structuredContent;
      assert.match(summary, { ...expected, claudeUsageMayBeIncompleteBefore: "2026-06-10" });
      assert.deepEqual(
        Object.keys(summary ?? {}).filter((key) => ["agents", "series"].includes(key)),
        [],
      );

      assert.match((yield* query("usage-show", { ...range, by: "speed" })).structuredContent, {
        groups: [{ id: "standard", ...tokens }],
      });
      const overTime = query("usage-show", { ...range, series: true });
      assert.match((yield* overTime).structuredContent, {
        ...expected,
        series: [{ id: expected.groups[0]?.id, tokens: 60 }],
      });

      for (const report of ["insights-show", "insights-failures"]) {
        assert.match((yield* query(report, range)).structuredContent, range);
      }

      const reportFor = (section: string) =>
        query("insights-show", { ...range, project: hub.project, section });

      assert.match((yield* reportFor("overview")).structuredContent, {
        ...range,
        current: { sessions: 1 },
        previous: { sessions: 1 },
        previousPeriod: { from: "2026-05-02", to: "2026-05-31" },
      });
      assert.match((yield* reportFor("skills")).structuredContent, { skills: [] });

      for (const part of ["turns", "tools"]) {
        assert.match((yield* reportFor(part)).structuredContent, {
          ...range,
          current: {},
          previous: {},
        });
      }

      assert((yield* query("insights-show", { section: "skills", by: "agent" })).isError);
      assert((yield* query("insights-show", { repository: orchard })).isError);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a running MCP client loses history access on revocation but keeps project access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { query, setSessionAccess, owner, reader, project, key, text, question } =
        yield* mcpHistory;

      const sessions = query("sessions-list", { project });
      const search = query("sessions-search", { text, project, from: "2026-01-01" });
      const read = query("sessions-show", { session: key.session, from: 2, offset: 8192 });
      const totals = query("usage-show", {});
      const failures = query("insights-failures", { project });

      const requests = [
        sessions,
        search,
        read,
        totals,
        failures,
        query("sessions-outline", { session: key.session }),
        query("insights-show", { section: "overview", project }),
      ];

      for (const request of requests) {
        assert(!(yield* request).isError);
      }

      yield* setSessionAccess(owner, reader.id, false);

      for (const request of requests) {
        const denied = yield* request;
        assert(denied.isError);
        assert.contains(JSON.stringify(denied), "Denied");
        assert.notContains(JSON.stringify(denied), key.session);
        assert.notContains(JSON.stringify(denied), text);
        assert.notContains(JSON.stringify(denied), question);
      }

      assert.match((yield* reader.client("ReadProjects", {})).projects, [{ projectId: project }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

const cliHistory = Effect.gen(function* () {
  const hub = yield* recordedSession;
  const { reader } = hub;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const cli = (...args: string[]) => spawner.string(cliProcess(args, { env: reader.env }));

  return { ...hub, cli };
});

test(
  "the CLI accepts session filters, reports, outlines and plan refreshes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, key, project, machineId, question, reader } = yield* cliHistory;

      const found = yield* cli(
        "sessions",
        "list",
        "--projects",
        `${project},null`,
        "--machines",
        machineId,
        "--agents",
        "pi,codex",
        "--active-from",
        "2026-06-02",
        "--started-by",
        "null",
        "--counts",
      );

      assert.match(JSON.parse(found), {
        sessions: [{ session: key.session }],
        counts: [{ sessions: 1 }],
      });
      assert.match(JSON.parse(yield* cli("sessions", "outline", key.session)), {
        prompts: [{ text: question }],
      });
      assert.match(
        JSON.parse(
          yield* cli(
            "insights",
            "--section",
            "overview",
            "--from",
            "2026-06-01",
            "--to",
            "2026-06-30",
          ),
        ),
        { current: { sessions: 1 } },
      );
      assert.match(JSON.parse(yield* cli("limits", "refresh")), { requested: true });

      const mcp = yield* connect(reader.env);
      const tools = yield* mcp.listTools();
      const list = tools.find(({ name }) => name === "sessions-list");
      assert.contains(list?.description ?? "", "without saidBy or startedBy");
      const help = yield* cli("sessions", "list", "--help");
      assert.contains(help.replace(/\s+/g, " "), "without --said-by or --started-by");
      const tool = tools.find(({ name }) => name === "limits-refresh");
      assert(tool);
      assert.equal(tool.annotations?.readOnlyHint, false);
      assert.match((yield* mcp.callTool({ tool, arguments: {} })).structuredContent, {
        requested: true,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI names the projects, machines and top sessions in a usage report, and links to the sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, key, machineId, reader } = yield* cliHistory;
      const [machine] = (yield* reader.client("ReadProjects", {})).machines;
      assert(machine);

      const report = (by: string) =>
        cli("usage", "show", "--by", by, "--from", "2026-06-01", "--to", "2026-07-02");

      assert.match(JSON.parse(yield* report("type")), {
        groups: [
          { id: "cacheRead", cacheRead: 12 },
          { id: "input", input: 28 },
          { id: "output", output: 20 },
        ],
      });
      const byProject = yield* report("project");

      const top = {
        projectName: "Orchard",
        machineName: machine.label,
        link: `${reader.env.FLEETFROG_HUB_URL}/sessions/${key.session}`,
      };

      assert.match(JSON.parse(byProject), {
        groups: [{ name: "Orchard" }],
        topSessions: [top],
      });
      assert.match(JSON.parse(yield* report("machine")), {
        groups: [{ id: machineId, name: machine.label }],
      });

      const inRepository = (remote: string) =>
        cli("usage", "show", "--by", "repository", "--repository", remote, "--from", "2026-06-01");

      assert.match(JSON.parse(yield* report("repository")), { groups: [{ id: orchard }] });
      assert.match(JSON.parse(yield* inRepository("git@example.test:orchard.git")), {
        groups: [{ id: orchard }],
      });
      assert.match(JSON.parse(yield* inRepository("https://example.test/meadow")), { groups: [] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the hub validates the local zone only when a command uses calendar days",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader } = yield* cliHistory;

      const run = (TZ: string, ...args: string[]) =>
        cliProcess(args, { env: { ...reader.env, TZ } });

      const named = yield* run("GMT+0", "usage");
      assert.equal<number>(yield* named.exitCode, 0);
      const unfiltered = yield* run("AEST-10", "sessions", "list");
      assert.equal<number>(yield* unfiltered.exitCode, 0);

      for (const zone of ["EST5", "AEST-10"]) {
        const offset = yield* run(zone, "usage");
        const message = yield* offset.stderr.pipe(Stream.decodeText(), Stream.mkString);
        assert.equal<number>(yield* offset.exitCode, 2);
        assert.contains(message, "--time-zone");
      }

      const explicit = yield* run("EST5", "usage", "--time-zone", "Australia/Brisbane");
      assert.equal<number>(yield* explicit.exitCode, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI reports a month of project usage up to the last day asked for",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* cliHistory;
      yield* withEarlierClaudeUsage(hub);
      const { cli, project, expected } = hub;

      const output = yield* cli(
        "usage",
        "show",
        "--project",
        project,
        "--to",
        "2026-07-02",
        "--time-zone",
        "UTC",
      );

      assert.match(JSON.parse(output), {
        ...expected,
        from: "2026-06-03",
        to: "2026-07-02",
        timeZone: "UTC",
        claudeUsageMayBeIncompleteBefore: "2026-06-10",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an explicit CLI offset limits the answer to one window",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, key, text, firstPart } = yield* cliHistory;

      const start = yield* cli("sessions", "show", key.session, "--from", "2", "--offset", "0");

      assert.match(JSON.parse(start), {
        events: [
          { ordinal: 2, length: 8192 + text.length, event: { body: firstPart } },
          { ordinal: 3 },
        ],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "without an offset the CLI returns the whole answer",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, key, text, firstPart } = yield* cliHistory;
      const full = yield* cli("sessions", "show", key.session, "--from", "2");
      const page = yield* decodeEvents(full);
      assert.match(page, {
        events: [{ ordinal: 2, event: { body: firstPart + text } }, { ordinal: 3 }],
      });
      assert.equal(page.usage, undefined);

      const one = yield* cli("sessions", "show", key.session, "--from", "2", "--limit=1");

      assert.match(JSON.parse(one), {
        events: [{ ordinal: 2, event: { body: firstPart + text } }],
        from: 3,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP reports plan limits as JSON and explains when session access is missing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, setSessionAccess, owner, reportLimits } = yield* setup;
      const query = yield* readOnlyTools(reader.env);
      const resetsAt = "2026-06-03T10:00:00.000Z";
      const window = { minutes: 300, name: null, usedPercent: 25, resetsAt };
      const now = yield* DateTime.now;
      const resetsLater = DateTime.add(now, { hours: 3 });
      const runsOutAt = DateTime.toEpochMillis(DateTime.add(now, { minutes: 30 }));
      yield* reportLimits([
        HomeLimits.cases.Read.make({
          tool: "claude-code",
          home: "/private-folder",
          account: "private-account",
          plan: "Claude Ultra",
          windows: [
            { ...window, resetsAt: DateTime.makeUnsafe(resetsAt) },
            { ...window, usedPercent: 80, resetsAt: resetsLater },
          ],
        }),
      ]);

      const plans = query("limits-show", {});
      const result = yield* plans;
      assert.matchOnly(result.structuredContent, {
        accounts: [
          {
            tool: "claude-code",
            plan: "Ultra",
            accountNumber: 1,
            ageSeconds: Schema.is(Count),
            readAt: /^\d{4}-\d{2}-\d{2}T/,
            pastResets: [],
            windows: [
              { ...window, name: "5 hours", runsOutAt: null },
              {
                ...window,
                name: "5 hours",
                usedPercent: 80,
                resetsAt: DateTime.formatIso(resetsLater),
                runsOutAt: (at: unknown) =>
                  Predicate.isString(at) && Math.abs(Date.parse(at) - runsOutAt) < 60_000,
              },
            ],
          },
        ],
      });
      assert.deepEqual((yield* query("limits-show", { agent: "codex" })).structuredContent, {
        accounts: [],
      });
      assert((yield* query("limits-show", { agent: "deepseek" })).isError);

      yield* setSessionAccess(owner, reader.id, false);
      const denied = yield* plans;
      assert(denied.isError);
      assert.contains(JSON.stringify(denied.content), "sessions in all projects");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI names a wrong flag and what it takes, without repeating the value",
  liveEffect(() =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const refusal = (...args: string[]) =>
        spawner.string(cliProcess(args), {
          includeStderr: true,
        });

      const [hyphens, id, starter] = yield* Effect.all(
        [
          refusal("sessions", "search", "--private phrase"),
          refusal("projects", "create", "Orchard", "--project", "private"),
          refusal("sessions", "list", "--started-by", "private"),
        ],
        { concurrency: 3 },
      );

      assert.contains(hyphens, "--help");
      assert.contains(id, "project: Expected a UUID.");
      assert.contains(starter, "started-by: Expected a UUID.");
      assert.notContains(hyphens + id + starter, "private");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI keeps sessions and plan limits from agents only a newer hub knows",
  liveEffect(() =>
    Effect.gen(function* () {
      const tool = "future-agent";

      const session = {
        session: randomUUID(),
        conversation: randomUUID(),
        tool: "codex",
        project: null,
        machine: "orchard",
        title: null,
        latest: null,
        startedBy: null,
        startedAt: null,
        activeAt: null,
        folder: null,
        reply: null,
        subagent: null,
        events: 2,
        prompts: 1,
        worked: 0,
        incomplete: false,
        endedShort: false,
        started: 0,
        startedTools: [],
      };

      const before = "/" + session.session;

      const page = {
        sessions: [
          { ...session, startedTools: [tool] },
          { ...session, session: randomUUID(), tool },
        ],
        before,
      };

      assert(Schema.is(SessionList)({ sessions: [session], before }));
      assert(!Schema.is(SessionList)(page));

      const env = yield* laterHub({
        "sessions-list": page,
        "limits-show": {
          accounts: [
            {
              tool,
              plan: "Orchard",
              windows: [],
              ageSeconds: 1,
              accountNumber: 1,
              readAt: "2026-06-03T10:00:00.000Z",
            },
          ],
        },
        "sessions-search": {
          hits: [{ ...session, tool, ordinal: 1, kind: "user", offset: 0, snippet: "pear" }],
          before: null,
        },
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (...args: string[]) => spawner.string(cliProcess(args, { env }));

      assert.match(JSON.parse(yield* run("sessions", "list")), {
        sessions: [{ tool: "codex" }, { tool }],
        before,
      });
      assert.match(JSON.parse(yield* run("limits", "show")), {
        accounts: [{ tool, plan: "Orchard" }],
      });
      assert.match(JSON.parse(yield* run("sessions", "search", "pear")), {
        hits: [{ tool, snippet: "pear" }],
      });
      assert.equal(yield* run("sessions", "list", "--agent", tool), "");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
