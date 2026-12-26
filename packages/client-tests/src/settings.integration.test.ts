import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, connect } from "./testCli.ts";

test(
  "the CLI and its local MCP server use the token's settings access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc } = yield* installation;
      const owner = yield* signIn("owner");
      const { id, env, client } = yield* grant(owner, "read");
      const mcp = yield* connect(env);

      const canAct = mcp
        .listTools()
        .pipe(Effect.map((tools) => tools.some(({ name }) => name === "actions-run")));

      assert.equal(yield* canAct, false);
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Update",
          id,
          revision: 1,
          projects: "all",
          historyRead: false,
          settingsWrite: true,
          label: "Workshop",
        })).outcome,
        "Success",
      );
      assert.equal(yield* canAct, true);

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (...args: string[]) =>
        spawner.string(ChildProcess.make(process.execPath, [cliPath, ...args], { env }));

      const { revision } = yield* run("actions", "--area", "scanning").pipe(
        Effect.flatMap(
          Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ revision: Schema.String }))),
        ),
      );

      yield* run(
        "act",
        "--action",
        "UpdatePolling",
        "--revision",
        revision,
        "--input",
        '{"githubSeconds":1800}',
      );
      assert.match((yield* client("Actions", { area: "scanning" })).current, {
        githubSeconds: 1800,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
