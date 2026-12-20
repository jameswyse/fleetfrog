import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer, Schema, Struct } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation, installationWithMachine } from "./installation.testSupport.ts";

const connect = Effect.fnUntraced(function* (env: Record<string, string>) {
  return Context.get(
    yield* Layer.build(
      McpClient.layerStdio({
        name: "test",
        version: "1",
        command: ChildProcess.make(process.execPath, ["src/projects/mcp.ts"], { env }),
        protocol: McpProtocol.v2025_11_25,
      }),
    ),
    McpClient.McpClient,
  );
});

const serve = Effect.fnUntraced(function* (
  respond: (body: ProjectCommand | null) => HttpServerResponse.HttpServerResponse,
) {
  const token = crypto.randomUUID();

  const route = HttpRouter.add(
    "POST",
    "/rpc/projects",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (request.headers.authorization !== `Bearer ${token}`) {
        return HttpServerResponse.empty({ status: 403 });
      }

      const body = yield* HttpServerRequest.schemaBodyJson(Schema.NullOr(ProjectCommand)).pipe(
        Effect.orDie,
      );

      return respond(body);
    }),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(route, { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );

  return {
    FLEETFROG_HUB_URL: HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address,
    ),
    FLEETFROG_PROJECTS_TOKEN: token,
  };
});

test(
  "the CLI retries a lost create receipt with the original project and command IDs",
  liveEffect(() =>
    Effect.gen(function* () {
      const requests: ProjectCommand[] = [];

      const env = yield* serve((command) => {
        if (!command) {
          return HttpServerResponse.empty({ status: 400 });
        }

        requests.push(command);

        if (requests.length === 1) {
          return HttpServerResponse.empty();
        }

        return HttpServerResponse.jsonUnsafe({
          projectId: command.projectId,
          commandId: command.commandId,
          revision: 1,
          status: "Saved",
        });
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(
        ChildProcess.make(
          process.execPath,
          ["src/projects/cli.ts", "create", "--name", "Orchard"],
          { env },
        ),
      );

      const receipt = yield* Schema.decodeEffect(Schema.fromJsonString(ProjectReceipt))(output);
      assert.equal(receipt.status, "Saved");

      const expected = {
        _tag: "Create",
        name: "Orchard",
        projectId: receipt.projectId,
        commandId: receipt.commandId,
      } as const;

      assert.deepEqual(requests, [expected, expected]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a running MCP client reads linked copies and respects revocation without disclosing private data",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, post, signIn, scan } = yield* installationWithMachine;
      const cookie = yield* signIn("owner");
      const { env, id, client } = yield* grant(cookie, "edit");
      yield* scan("backend");
      const projectId = crypto.randomUUID();
      yield* client.execute({
        _tag: "Create",
        projectId,
        commandId: crypto.randomUUID(),
        name: "Orchard",
      });
      yield* client.execute({
        _tag: "Link",
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/backend",
        purpose: "API",
      });
      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();
      const create = tools.find((item) => item.name === "create");
      assert(create);
      const missing = yield* mcp.callTool({ tool: create, arguments: { name: "Orchard" } });
      assert(missing.isError);
      const tool = tools.find((item) => item.name === "read");
      assert(tool);
      const read = mcp.callTool({ tool, arguments: { projectId } });
      assert.match((yield* read).structuredContent, {
        links: [{ copies: [{ path: "/private-path/backend", online: false }] }],
      });
      assert.equal((yield* post("/rpc/projects/grants", cookie, { revoke: id })).status, 200);
      const denied = yield* read;
      assert(denied.isError);
      assert.contains(JSON.stringify(denied), "Denied");
      assert.notContains(JSON.stringify(denied), "Orchard");
      assert.notContains(JSON.stringify(denied), "/private-path/backend");

      const invalid = yield* mcp.callTool({
        tool,
        arguments: { projectId: "private malformed input" },
      });

      assert(invalid.isError);
      assert.notContains(JSON.stringify(invalid), "private malformed input");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an MCP link repeated after a lost reply leaves the owner's removal in place",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn } = yield* installation;
      const { env, client } = yield* grant(yield* signIn("owner"), "edit");
      const projectId = crypto.randomUUID();
      yield* client.execute({
        _tag: "Create",
        projectId,
        commandId: crypto.randomUUID(),
        name: "Orchard",
      });
      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "link");
      assert(tool);
      const linkId = crypto.randomUUID();
      const commandId = crypto.randomUUID();
      const input = { projectId, key: "remote:example.test/backend", linkId, commandId };

      for (const id of ["linkId", "commandId"] as const) {
        assert((yield* mcp.callTool({ tool, arguments: Struct.omit(input, [id]) })).isError);
      }

      const link = mcp.callTool({ tool, arguments: input });
      const { structuredContent: receipt } = yield* link;
      assert.match(receipt, { status: "Saved", commandId, revision: 2 });
      yield* client.execute({
        _tag: "Unlink",
        projectId,
        commandId: crypto.randomUUID(),
        linkId,
        revision: 2,
      });
      assert.deepEqual((yield* link).structuredContent, receipt);
      assert.deepEqual((yield* client.read).projects[0]?.links, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a denied retry keeps the uncertain outcome and IDs from the first write",
  liveEffect(() =>
    Effect.gen(function* () {
      const projectId = crypto.randomUUID();
      const commandId = crypto.randomUUID();
      let calls = 0;

      const env = yield* serve(() =>
        ++calls === 1 ? HttpServerResponse.empty() : HttpServerResponse.empty({ status: 403 }),
      );

      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "create");
      assert(tool);

      const result = yield* mcp.callTool({
        tool,
        arguments: { name: "Orchard", projectId, commandId },
      });

      assert(result.isError);
      const body = JSON.stringify(result);
      assert.contains(body, "Denied");
      assert.contains(body, "Unknown");
      assert.contains(body, projectId);
      assert.contains(body, commandId);
      assert.equal(calls, 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
