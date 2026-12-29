import { NodeServices } from "@effect/platform-node";
import { Effect, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connect } from "./testCli.ts";

test(
  "file commands require the admin's machine permission and list allowed folders through MCP and the CLI",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { machineId, agents, agent, asMachine } = hub;
      const cookie = yield* hub.signIn("admin");
      const { id, env } = yield* hub.grant(cookie, "read");
      const mcp = yield* connect(env);

      const offered = mcp.listTools().pipe(
        Effect.map((tools) =>
          tools
            .map((t) => t.name)
            .filter((name) => name.startsWith("files-"))
            .toSorted(),
        ),
      );

      assert.deepEqual(yield* offered, []);

      const updated = yield* hub.rpc(cookie, {
        _tag: "Update",
        id,
        revision: 1,
        label: "Build runner",
        projects: "all",
        fleetActions: true,
        historyRead: false,
      });

      assert.equal(updated.outcome, "Success");
      assert.deepEqual(yield* offered, [
        "files-cancel",
        "files-confirm",
        "files-list",
        "files-review",
        "files-send",
        "files-status",
      ]);

      const commands = yield* agents.connect({
        machineId,
        capabilities: { allowedTiers: ["send"], updatesItself: false, policyReadable: true },
      });

      yield* commands.pipe(
        Stream.runForEach((command) => {
          if (command._tag !== "Transfer" || command.request._tag !== "List") {
            return Effect.void;
          }

          return agent.ReportTransfer(
            {
              requestId: command.requestId,
              reply: {
                _tag: "Listed",
                roots: ["/out"],
                folder: "/out",
                entries: [{ name: "build.zip", size: 123 }],
              },
            },
            asMachine,
          );
        }),
        Effect.forkScoped,
      );
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const result = yield* spawner.string(cliProcess(["files", "list", machineId], { env }));
      assert.contains(result, "build.zip");
      const tool = (yield* mcp.listTools()).find((t) => t.name === "files-list");
      assert(tool);
      const answer = yield* mcp.callTool({ tool, arguments: { machine: machineId } });
      assert.match(answer.structuredContent, { entries: [{ name: "build.zip", size: 123 }] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
