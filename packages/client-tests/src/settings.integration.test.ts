import { NodeServices } from "@effect/platform-node";
import { Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation, installationWithMachine } from "@fleetfrog/hub/testInstallation";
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

      const run = (...args: string[]) => spawner.string(ChildProcess.make(cliPath, args, { env }));

      const typo = yield* ChildProcess.make(cliPath, ["settings", "list", "scannning"], { env });
      assert.equal<number>(yield* typo.exitCode, 2);

      for (const args of [
        ["githbu-seconds=1800", "--yes"],
        ["github-seconds", "--yes"],
        ["github-seconds=1800"],
      ]) {
        const invalid = yield* ChildProcess.make(
          cliPath,
          ["settings", "set", "scanning", ...args],
          { env },
        );

        assert.equal<number>(yield* invalid.exitCode, 2);
      }

      const { revision } = yield* run("settings", "list", "scanning").pipe(
        Effect.flatMap(
          Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ revision: Schema.String }))),
        ),
      );

      yield* run("settings", "set", "scanning", "github-seconds=1800", "--revision", revision);
      assert.match((yield* client("Actions", { area: "scanning" })).current, {
        githubSeconds: 1800,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a permitted CLI rescan reaches the machine through the general actions pair",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const owner = yield* hub.signIn("member", "user");
      const { id, env } = yield* hub.grant(owner, "read");
      const { machineId } = hub;

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const actions = (...args: string[]) =>
        spawner.string(ChildProcess.make(cliPath, ["actions", ...args], { env }));

      assert.notContains(yield* actions(), "rescan");
      assert.equal(
        (yield* hub.rpc(owner, {
          _tag: "Update",
          id,
          revision: 1,
          label: "Workshop",
          historyRead: false,
          projects: "all",
          fleetActions: true,
        })).outcome,
        "Success",
      );
      assert.contains(yield* actions(), "rescan");

      const offline = yield* ChildProcess.make(
        cliPath,
        ["actions", "run", "rescan", "--target", machineId, "--yes"],
        { env },
      );

      assert.equal<number>(yield* offline.exitCode, 1);

      const commands = yield* hub.agents.connect({
        machineId,
        capabilities: {
          allowedTiers: ["git"],
          policyReadable: true,
          updatesItself: false,
          reportsLiveUsage: true,
        },
      });

      yield* actions("run", "rescan", "--target", machineId, "--yes");

      const refresh = yield* commands.pipe(
        Stream.filter((command) => command._tag === "Refresh"),
        Stream.runHead,
      );

      assert(Option.isSome(refresh));
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "RescanRequested", machineId },
      });
      yield* hub.scan("orchard");

      const machine = yield* actions("list", "rescan").pipe(
        Effect.flatMap(
          Schema.decodeEffect(
            Schema.fromJsonString(
              Schema.Struct({
                current: Schema.NonEmptyArray(Schema.Struct({ name: Schema.String })),
              }),
            ),
          ),
        ),
        Effect.map(({ current }) => current[0].name),
      );

      assert.contains(yield* actions("list", "fetch", "--target", machine), machineId);
      assert.contains(yield* actions("run", "fetch", "--target", machine, "--yes"), "batchId");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
