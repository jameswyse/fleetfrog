import { NodeServices } from "@effect/platform-node";
import { Effect, Fiber, Option, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connect, connectToHub } from "./testCli.ts";

test(
  "CLI and MCP clients can request one measured cache but cannot approve it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { machineId: machine } = hub;
      const owner = yield* hub.signIn("owner", "admin");
      const { id, env } = yield* hub.grant(owner, "read");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (args: string[]) =>
        spawner.string(cliProcess(["caches", ...args, "--machine", machine, "--json"], { env }), {
          includeStderr: true,
        });

      const commands = yield* hub.agents.connect({
        machineId: machine,
        capabilities: {
          cleansPackageCaches: true,
          allowedTiers: ["cleanup"],
          updatesItself: false,
          policyReadable: true,
        },
      });

      yield* hub.scan("orchard");
      assert.match(yield* run(["list"]), /doesn't have access/);
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        label: "Workshop",
        historyRead: false,
        projects: "all",
        fleetActions: true,
      });

      const stdio = yield* connect(env);
      const list = (yield* stdio.listTools()).find((tool) => tool.name === "caches-list");
      assert(list);

      const scan = yield* stdio
        .callTool({ tool: list, arguments: { machine } })
        .pipe(Effect.forkScoped);

      const command = Option.getOrThrow(
        yield* commands.pipe(
          Stream.filter((c) => c._tag === "MeasurePackageCaches"),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        ),
      );

      const stamp = "a".repeat(64);

      const result = {
        _tag: "Measured",
        caches: [
          {
            tool: "pnpm",
            path: "/store/v11",
            version: "12.30.1",
            otherPaths: [],
            stamp,
            bytes: 2500,
          },
        ],
      } as const;

      assert.match((yield* Fiber.join(scan).pipe(Effect.timeout("10 seconds"))).structuredContent, {
        _tag: "Measuring",
        message: /List this machine's caches again within five minutes/,
      });
      assert((yield* stdio.listTools()).some((tool) => tool.name === "caches-cleanup"));
      yield* hub.agent.ReportPackageCaches({ requestId: command.requestId, result }, hub.asMachine);
      assert.deepEqual(JSON.parse(yield* run(["list"])), result);

      const requested = {
        applied: "ApprovalRequested",
        result: { state: "Waiting", link: /\/approve\// },
      };

      assert.match(
        JSON.parse(yield* run(["cleanup", "--tool", "pnpm", "--stamp", stamp])),
        requested,
      );

      for (const connection of [connect(env), connectToHub(env)]) {
        const mcp = yield* connection;
        const tools = yield* mcp.listTools();
        const cleanup = tools.find((tool) => tool.name === "caches-cleanup");
        assert(cleanup);
        assert.match(cleanup.annotations, { destructiveHint: true, readOnlyHint: false });
        assert.match(tools.find((tool) => tool.name === "caches-list")?.annotations, {
          readOnlyHint: true,
        });

        const response = yield* mcp.callTool({
          tool: cleanup,
          arguments: { machine, tool: "pnpm", stamp },
        });

        assert.match(response.structuredContent, requested);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
