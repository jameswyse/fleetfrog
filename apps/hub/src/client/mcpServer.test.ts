import { randomUUID } from "node:crypto";

import { NodeHttpClient } from "@effect/platform-node";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { Effect, Logger, Schema } from "effect";
import { McpClient, McpProtocol, type McpSchema } from "effect/ai";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  common,
  counts,
  correction,
  folder,
  header,
  line,
  setup,
  usage,
} from "../history/testHistory.ts";
import { sessionLibrary } from "../history/testSessions.ts";
import { traceReceiver } from "../testTraceReceiver.ts";
import { installation } from "./testInstallation.ts";

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

const listTools = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

const send = Effect.fnUntraced(function* (
  url: string,
  headers: Record<string, string>,
  body: unknown = initialize,
  method: string = "POST",
) {
  const response = yield* Effect.promise((signal) =>
    fetch(url + mcpPath, {
      method,
      signal,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      ...(method === "POST" && { body: JSON.stringify(body) }),
    }),
  );

  return {
    status: response.status,
    headers: response.headers,
    text: yield* Effect.promise(() => response.text()),
  };
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const startSession = Effect.fnUntraced(function* (url: string, token: string) {
  const started = yield* send(url, bearer(token));
  assert.equal(started.status, 200);
  assert.equal(started.headers.get("cache-control"), "no-store");
  const session = started.headers.get("mcp-session-id");
  assert(session);

  return { ...bearer(token), "mcp-session-id": session, "mcp-protocol-version": "2025-11-25" };
});

const validator = new AjvJsonSchemaValidator();

function checkAnswer(tool: McpSchema.Tool, result: McpSchema.CallToolResult) {
  if (result.isError) {
    assert.equal(result.structuredContent, undefined);
  } else if (tool.outputSchema) {
    const { valid, errorMessage } = validator.getValidator(tool.outputSchema)(
      result.structuredContent,
    );

    assert(valid, `${tool.name}: ${errorMessage}`);
  }
}

const connect = Effect.fnUntraced(function* (
  env: { readonly FLEETFROG_HUB_URL: string; readonly FLEETFROG_PROJECTS_TOKEN: string },
  protocol: Parameters<typeof McpClient.http>[0]["protocol"] = McpProtocol.v2026_07_28,
) {
  const transport = yield* McpClient.http({
    url: env.FLEETFROG_HUB_URL + mcpPath,
    protocol,
    headers: bearer(env.FLEETFROG_PROJECTS_TOKEN),
  });

  const client = yield* McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

  const tools = yield* client.listTools();

  const call = (name: string, args: Schema.JsonObject = {}) => {
    const tool = tools.find((item) => item.name === name);
    assert(tool);

    return client
      .callTool({ tool, arguments: args })
      .pipe(Effect.tap((result) => Effect.sync(() => checkAnswer(tool, result))));
  };

  return { tools, call };
}, Effect.provide(NodeHttpClient.layerFetch));

const reply = (result: McpSchema.CallToolResult) => {
  const [content] = result.content;
  assert(content?.type === "text");

  return Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject))(content.text);
};

const question = "Which lid passed the fit test?";
const answer = "Use the private blue lid.";

const recorded = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position } = hub;

  const saved = yield* history.append(machineId, {
    ...key,
    position,
    target: 3,
    pieces: [
      header,
      line({ ...common, at: "2026-06-03T09:00:00Z", kind: "user", body: question }),
      line({ ...common, at: "2026-06-03T09:05:00Z", kind: "assistant", body: answer }),
    ],
  });

  assert.equal(saved._tag, "Position");
  yield* hub.describer.describeUnread;

  return hub;
});

test(
  "MCP refuses every request without a valid client token and reveals nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn, grant } = yield* installation;
      const cookie = yield* signIn("owner");
      const { env } = yield* grant(cookie, "read");
      const token = env.FLEETFROG_PROJECTS_TOKEN;
      const browser = cookie.slice(cookie.indexOf("=") + 1);

      for (const headers of [
        {},
        { cookie },
        bearer(""),
        bearer("wrong"),
        bearer(browser),
        { ...bearer("wrong"), cookie },
        { authorization: token },
        { authorization: `Basic ${token}` },
      ]) {
        for (const method of ["POST", "GET", "DELETE", "OPTIONS", "QUERY", "PROPFIND"]) {
          for (const body of [initialize, listTools]) {
            const refused = yield* send(url, headers, body, method);
            assert.equal(refused.status, 401);
            assert.match(refused.headers.get("www-authenticate") ?? "", /^Bearer /);
            assert.equal(refused.headers.get("mcp-session-id"), null);
            assert.equal(refused.text, "Send a valid bearer token.");
          }
        }
      }

      for (const authorization of [`Bearer ${token}`, `bearer ${token}`, `BEARER  ${token}`]) {
        assert.equal((yield* send(url, { authorization })).status, 200);
      }
    }),
  ),
);

test(
  "turning sign-in off leaves MCP closed without a token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn, post } = yield* installation;
      const cookie = yield* signIn("owner");
      const turnedOff = yield* post("/auth/methods", cookie, { _tag: "TurnOff" });
      assert.equal(turnedOff.status, 200);

      for (const headers of [{}, { cookie }, bearer("wrong")]) {
        assert.equal((yield* send(url, headers)).status, 401);
      }
    }),
  ),
);

test(
  "MCP refuses a request from any web page, even with a valid token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn, grant } = yield* installation;
      const { env } = yield* grant(yield* signIn("owner"), "read");

      for (const origin of ["https://attacker.example", url, "null"]) {
        const refused = yield* send(url, { ...bearer(env.FLEETFROG_PROJECTS_TOKEN), origin });
        assert.equal(refused.status, 403);
        assert.equal(refused.headers.get("mcp-session-id"), null);
        assert.equal(refused.headers.get("access-control-allow-origin"), null);
      }
    }),
  ),
);

test(
  "an MCP session works only with the token that started it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn, grant, rpc } = yield* installation;
      const cookie = yield* signIn("owner");
      const first = yield* grant(cookie, "read");
      const second = yield* grant(cookie, "read");
      const session = yield* startSession(url, first.env.FLEETFROG_PROJECTS_TOKEN);
      const other = yield* startSession(url, second.env.FLEETFROG_PROJECTS_TOKEN);

      assert.contains((yield* send(url, session, listTools)).text, "history-sessions");

      const sealed = session["mcp-session-id"];
      const [id = "", seal = ""] = sealed.split(".");
      const [, otherSeal = ""] = other["mcp-session-id"].split(".");

      for (const attempt of [sealed, id, `${id}.`, `${id}.${otherSeal}`, seal, "", "."]) {
        const refused = yield* send(url, { ...other, "mcp-session-id": attempt }, listTools);
        assert.equal(refused.status, 404);
        assert.notContains(refused.text, "history-sessions");
      }

      assert.equal((yield* send(url, { ...session, "mcp-session-id": id }, listTools)).status, 404);

      const revoke = { _tag: "Revoke", id: first.id, revision: 1 };
      assert.equal((yield* rpc(cookie, revoke)).outcome, "Success");
      assert.equal((yield* send(url, session, listTools)).status, 401);
      assert.equal((yield* send(url, other, listTools)).status, 200);
    }),
  ),
);

const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
];

for (const protocol of protocols) {
  test(
    `an agent finds earlier work over MCP ${protocol.protocolVersion}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { reader, key, project, machineId, url } = yield* recorded;
        const { call } = yield* connect(reader.env, protocol);
        const [machine] = (yield* reader.client("ReadProjects", {})).machines;
        assert(machine);

        const source = {
          session: key.session,
          tool: "codex",
          project,
          projectName: "Orchard",
          machine: machineId,
          machineName: machine.label,
          startedAt: "2026-06-03T09:00:00.000Z",
          incomplete: false,
        };

        const link = `${url}/sessions/${key.session}`;
        const match = { ordinal: 2, kind: "assistant", offset: 8, snippet: answer };

        assert.deepEqual(reply(yield* call("history-sessions", { text: "PRIVATE blue" })), {
          sessions: [
            {
              ...source,
              activeAt: "2026-06-03T09:05:00.000Z",
              folder,
              events: 3,
              title: question,
              startedBy: null,
              started: 0,
              match,
              link: `${link}?at=2&offset=8`,
            },
          ],
          before: null,
        });

        assert.deepEqual(reply(yield* call("history-search", { text: "private blue" })), {
          hits: [
            {
              ...source,
              ...match,
              title: question,
              startedBy: null,
              link: `${link}?at=2&offset=8`,
            },
          ],
          before: null,
        });

        assert.match(reply(yield* call("history-sessions", { project })), {
          sessions: [{ session: key.session, link }],
        });
      }),
    ),
  );
}

test(
  "an agent reads one long event from its search hit, then the correction after it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader, url } = yield* setup;
      const start = "x".repeat(100);
      const found = "The blue lid fits." + "y".repeat(8182);
      const claim = line({ ...common, kind: "assistant", body: start + found });

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 4,
        pieces: [
          header,
          claim.slice(0, 4000),
          claim.slice(4000, 8000),
          claim.slice(8000),
          correction,
          usage,
        ],
      });

      assert.equal(saved._tag, "Position");
      const { call } = yield* connect(reader.env);

      const read = (place: { from?: number; offset?: number; limit?: number }) =>
        call("history-session", { session: key.session, ...place }).pipe(Effect.map(reply));

      const link = `${url}/sessions/${key.session}`;
      const hit = { from: 1, offset: 100, limit: 1 };
      const first = yield* read(hit);
      assert.match(first, {
        events: [{ ordinal: 1, event: { body: found.slice(0, 8192) }, next: 8292 }],
        from: 2,
        link: `${link}?at=1&offset=100`,
      });
      assert.equal(JSON.stringify(first).includes("revision two"), false);

      const rest = yield* read({ ...hit, offset: 8292 });
      assert.match(rest, { events: [{ event: { body: found.slice(8192) } }], from: 2 });
      assert(!JSON.stringify(rest).includes('"next"'));

      assert.match(yield* read({ from: 2 }), {
        events: [{ event: { body: "Corrected to revision two." } }, { ordinal: 3 }],
        from: null,
      });
      assert.match(yield* read({ limit: 1 }), { events: [{ ordinal: 0 }], from: 1, link });
    }),
  ),
);

test(
  "answers match the result each tool declares, however much the token may see",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { editor, reader, project, otherProject, record, limitReader } = hub;

      const [starter] = yield* record([
        { project: otherProject, events: [{ kind: "user", body: "Plan the pond" }] },
      ]);

      const [session, unplaced] = yield* record([
        {
          parent: starter,
          tool: "claude-code",
          at: "2026-06-03T09:00:00.000Z",
          events: [
            { kind: "user", body: "Drain the pond" },
            { kind: "call", call: "one", name: "exec_command", body: "drain" },
            { kind: "result", call: "one", body: "x".repeat(9000) },
            { kind: "result", call: "two", body: "Unknown call" },
            { kind: "gap" },
            { kind: "usage", request: null, last: counts, total: counts },
          ],
        },
        { project: null, repository: null, at: "2026-06-02T09:00:00.000Z" },
      ]);

      assert(unplaced);

      for (const target of [
        { _tag: "JiraProject", site: "orchard.example.test", key: "SHOP" },
        { _tag: "AwsAccount", accountId: "123456789012" },
      ] as const) {
        yield* editor.client("AddReference", {
          projectId: project,
          linkId: randomUUID(),
          commandId: randomUUID(),
          label: "Work",
          purpose: "",
          target,
        });
      }

      yield* editor.client("Record", {
        commandId: randomUUID(),
        projectId: project,
        kind: "result",
        title: "The drain works",
      });

      yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId: project,
        title: "The pump guide is wrong",
        workaround: "Prime the pump first",
      });

      const connections = yield* Effect.forEach(protocols, (protocol) =>
        connect(reader.env, protocol).pipe(
          Effect.map((connection) => ({ protocol, ...connection })),
        ),
      );

      for (const { protocol, tools } of connections) {
        assert.deepEqual(
          tools.filter(({ outputSchema }) => outputSchema).map(({ name }) => name),
          protocol === McpProtocol.v2025_03_26
            ? []
            : ["list", "locate", "read", "history-sessions", "history-search", "history-session"],
        );
      }

      const readAll = Effect.fnUntraced(function* ({ call }: (typeof connections)[number]) {
        const jira = "SHOP-12";
        const text = "drain the pond";
        assert.match(reply(yield* call("list", { name: "Elsewhere" })), { projects: [] });
        assert.match(reply(yield* call("locate", { jira: "NONE-1" })), { matches: [] });
        assert.match(reply(yield* call("locate", { jira, only: "projects" })), {
          matches: [{ projectId: project }],
        });
        assert.match(reply(yield* call("locate", { jira })), {
          matches: [
            {
              references: [{}],
              records: [{ confirmedAt: null, source: null }],
              problems: [{ title: "The pump guide is wrong", status: "open" }],
            },
          ],
        });
        yield* call("list");
        yield* call("read", { projectId: project });
        assert.match(reply(yield* call("history-sessions", { text: "nowhere" })), {
          sessions: [],
        });
        assert.match(reply(yield* call("history-search", { text: "nowhere" })), { hits: [] });
        yield* call("history-session", { session, limit: 1 });

        return {
          listed: reply(yield* call("history-sessions")),
          found: reply(yield* call("history-search", { text })),
          page: reply(yield* call("history-session", { session })),
          unplaced: yield* call("history-session", { session: unplaced }),
        };
      });

      const readEverywhere = Effect.forEach(connections, readAll, { concurrency: "unbounded" });
      const startedBy = { kind: "subagent", session: starter, title: "Plan the pond" };

      for (const answers of yield* readEverywhere) {
        assert.match(answers.page, {
          session: { startedBy },
          events: [{}, {}, {}, { next: 8192 }, { counterpart: "missing" }, {}, {}],
        });
        assert.match(answers.listed, { sessions: [{}, { project: null }, { startedAt: null }] });
        assert(!answers.unplaced.isError);
      }

      yield* limitReader([project]);
      const unknownStarter = { ...startedBy, session: null, title: null };

      for (const answers of yield* readEverywhere) {
        assert.match(answers.page, { session: { startedBy: unknownStarter } });
        assert.match(answers.listed, { sessions: [{ startedBy: unknownStarter }] });
        assert.match(answers.found, { hits: [{ startedBy: unknownStarter }] });
        assert(answers.unplaced.isError);
      }
    }),
  ),
);

test(
  "a wrong argument is named with what it accepts, without repeating it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, key } = yield* recorded;
      const { call } = yield* connect(reader.env);

      const refusal = Effect.fnUntraced(function* (name: string, args: Schema.JsonObject) {
        const result = yield* call(name, args);
        assert(result.isError);

        return JSON.stringify(result.content);
      });

      const reference = yield* refusal("add-reference", {
        projectId: randomUUID(),
        linkId: randomUUID(),
        commandId: randomUUID(),
        label: "Board",
        purpose: "",
        target: { _tag: "JiraProject", site: "https://private.example.test", key: "SHOP" },
      });

      assert.match(reference, /target\.site: .*hostname/);
      assert.notContains(reference, "private");

      const session = key.session.toUpperCase();
      const uppercase = yield* refusal("history-session", { session });
      assert.match(uppercase, /session: .*lowercase/);
      assert.notContains(uppercase, session);

      const machine = randomUUID().toUpperCase();

      for (const tool of ["history-sessions", "history-usage", "library-search"]) {
        assert.match(yield* refusal(tool, { machine }), /machine: .*lowercase/);
      }

      assert.match(yield* refusal("read", { projectId: "private" }), /projectId: .*UUID/);
      assert.match(yield* refusal("read", {}), /projectId: Required/);
      assert.match(yield* refusal("locate", { remote: "acme/shop" }), /remote: .*github\.com/);
      assert.match(yield* refusal("history-search", { text: "ab", limit: 51 }), /text: .*limit: /);
      assert.notContains(yield* refusal("read", { projectId: "private" }), "private");
    }),
  ),
);

test(
  "MCP keeps a token to its projects, its access and its permission to read sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* recorded;
      const { owner, reader, editor, grant, rpc, create, permit, project, key } = hub;
      const hidden = randomUUID();
      yield* create(hidden, editor.client, "remote:example.test/hidden");

      const selected = yield* grant(owner, {
        _tag: "IssueReader",
        id: randomUUID(),
        label: "Hidden only",
        projects: [hidden],
      });

      const denied = Effect.fnUntraced(function* (
        request: ReturnType<Effect.Success<ReturnType<typeof connect>>["call"]>,
      ) {
        const result = yield* request;
        assert(result.isError);
        const refusal = JSON.stringify(result);
        assert.contains(refusal, "Denied");
        assert.notContains(refusal, key.session);
        assert.notContains(refusal, question);
      });

      const limited = yield* connect(selected.env);
      assert.match(reply(yield* limited.call("list")), {
        projects: [{ projectId: hidden }],
      });
      assert.notContains(JSON.stringify(yield* limited.call("list")), project);
      assert.deepEqual(reply(yield* limited.call("list", { name: "Orchard" })), {
        projects: [{ projectId: hidden, name: "Orchard", revision: 2 }],
      });
      assert.deepEqual(reply(yield* limited.call("list", { name: "Elsewhere" })), { projects: [] });

      const briefly = (remote: string) => limited.call("locate", { remote, only: "projects" });
      assert.deepEqual(reply(yield* briefly("example.test/hidden")), {
        matches: [{ projectId: hidden, name: "Orchard" }],
      });
      assert.deepEqual(reply(yield* briefly("example.test/orchard")), { matches: [] });
      const oneEvent = limited.call("history-session", { session: key.session, from: 1, limit: 1 });
      yield* denied(oneEvent);
      yield* denied(limited.call("history-sessions", { text: "private blue" }));
      yield* denied(limited.call("read", { projectId: project }));
      yield* denied(limited.call("problems", { projectId: project }));

      const allowed = {
        _tag: "Update",
        id: selected.id,
        revision: 1,
        label: "Hidden only",
        projects: [hidden],
        historyRead: true,
      };

      assert.equal((yield* rpc(owner, allowed)).outcome, "Success");
      assert.deepEqual(reply(yield* limited.call("history-sessions", { text: "private blue" })), {
        sessions: [],
        before: null,
      });
      yield* denied(limited.call("history-sessions", { project }));
      yield* denied(limited.call("history-session", { session: key.session }));
      yield* denied(oneEvent);

      const reading = yield* connect(reader.env);
      const created = { projectId: randomUUID(), commandId: randomUUID(), name: "Extra" };
      yield* denied(reading.call("create", created));
      const change = { projectId: project, commandId: randomUUID() };
      const report = { ...change, title: "The guide is wrong", workaround: "Ask first" };
      yield* denied(reading.call("report-problem", report));
      const fix = { ...change, problem: randomUUID(), note: "Rewritten" };
      yield* denied(reading.call("fix-problem", fix));
      assert.deepEqual(reply(yield* reading.call("problems", { projectId: project })), {
        problems: [],
        more: 0,
      });

      const editing = yield* connect(editor.env);
      assert(!(yield* editing.call("create", created)).isError);
      yield* denied(editing.call("history-sessions", {}));

      const open = reading.call("history-session", { session: key.session });
      assert(!(yield* open).isError);
      assert.equal((yield* rpc(owner, { ...permit, read: false })).outcome, "Success");
      yield* denied(open);
    }),
  ),
);

test(
  "MCP pages through more matches than an answer holds",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;
      const said = line({ ...common, kind: "assistant", body: "Checked the gasket." });

      const pieces = [header, ...Array.from({ length: 12 }, () => said)];
      const saved = yield* history.append(machineId, { ...key, position, target: 13, pieces });
      assert.equal(saved._tag, "Position");

      const Page = Schema.Struct({
        hits: Schema.Array(Schema.Struct({ ordinal: Schema.Int })),
        before: Schema.NullOr(Schema.String),
      });

      const { call } = yield* connect(reader.env);

      const page = Effect.fnUntraced(function* (args: { before?: string; limit?: number }) {
        const result = yield* call("history-search", { text: "gasket", ...args });

        return yield* Schema.decodeUnknownEffect(Page)(result.structuredContent);
      });

      const first = yield* page({});
      assert.equal(first.hits.length, 10);
      const { before } = first;
      assert(before);
      assert.deepEqual(yield* page({ before }), {
        hits: [{ ordinal: 11 }, { ordinal: 12 }],
        before: null,
      });
      assert.equal((yield* page({ limit: 1 })).hits.length, 1);
      assert((yield* call("history-search", { text: "gasket", limit: 51 })).isError);
    }),
  ),
);

test(
  "MCP keeps tokens, searches and results out of logs, traces and errors",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);

    return Effect.gen(function* () {
      const { tracing, bodies } = yield* traceReceiver;

      yield* Effect.gen(function* () {
        const { reader, url, database } = yield* recorded;
        const { call } = yield* connect(reader.env);
        const token = reader.env.FLEETFROG_PROJECTS_TOKEN;
        yield* call("history-sessions", { text: "private blue" });
        yield* call("history-sessions", { text: "private blue", unknown: "private argument" });
        yield* send(url, bearer("private-wrong-token"));

        yield* SqlClient.SqlClient.use((sql) =>
          Effect.gen(function* () {
            yield* sql`alter table history_events rename to offline_events`;
            const failed = JSON.stringify(yield* call("history-search", { text: "private blue" }));
            assert.contains(failed, "Unavailable");
            assert.notContains(failed, "history_events");

            yield* sql`alter table project_grants rename to offline_grants`;
            const offline = yield* send(url, bearer(token));
            assert.equal(offline.status, 503);
            assert.notContains(offline.text, "project_grants");
          }),
        ).pipe(Effect.provide(database));

        const entries = logs.join("");
        assert.contains(entries, "SqlError");

        for (const secret of [token, "private", question]) {
          assert.notContains(entries, secret);
        }
      }).pipe(Effect.scoped, Effect.provide(tracing));

      const spans = bodies.join("");
      assert.contains(spans, "History.Sessions");
      assert(!/private|Bearer|tools\/call|which lid/i.test(spans));
    }).pipe(Effect.provide(logger));
  }),
);
