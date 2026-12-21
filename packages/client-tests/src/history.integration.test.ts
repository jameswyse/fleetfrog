import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import {
  setup,
  header,
  correction,
  line,
  common,
  usage,
  folder,
  counts,
} from "@fleetfrog/hub/testHistory";
import { SessionPage } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, connect } from "./testCli.ts";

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
          sql`update history_events set body=repeat('x',${size}) where session=${key.session} and ordinal=1`,
      ).pipe(Effect.provide(database));
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(
        ChildProcess.make(
          process.execPath,
          [cliPath, "history-session", "--session", key.session, "--from", "1"],
          { env: reader.env },
        ),
      );

      const page = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SessionPage))(output);
      const first = page.events[0]?.event;
      assert(first?.kind === "assistant");
      assert.equal(first.body.length, size);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a running MCP client can follow a project into history only while the owner permits it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, project, owner, reader, key, position, rpc, permit } =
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
          ChildProcess.make(process.execPath, [cliPath, ...args], {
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

      assert.equal((yield* rpc(owner, { ...permit, read: false })).outcome, "Success");

      for (const request of [sessions, search, read, totals]) {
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
