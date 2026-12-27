import { NodeServices } from "@effect/platform-node";
import { Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation, installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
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
  "CLI rescans and Git actions reach the selected machine through the general actions pair",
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
          checksGitState: true,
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

      const [copy] = (yield* hub.checkouts.onMachine(machineId)).values();
      assert(copy);
      const none = { items: [], total: 0 };

      const git = {
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
        },
        operation: null,
        lastCommit: null,
        changed: none,
        untracked: none,
        stashes: none,
        branches: { items: [{ name: "feature", tip: null, upstream: null }], total: 1 },
        defaultBranch: "main",
        deletedBranches: none,
        droppedStashes: none,
        worktrees: [],
        lastFetchedAt: null,
      } as const;

      yield* hub.checkouts.apply({
        machineId,
        changed: [
          { ...copy, status: { _tag: "Read", git }, originUrl: "https://example.test/orchard.git" },
        ],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;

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
      const key = repositoryKey(copy.identity);

      for (const area of ["clone", "switch", "stash", "pull"]) {
        assert.contains(yield* actions("list", area, "--target", "orchard"), "revision");
      }

      const targets = [{ repositoryKey: key, machineId, path: copy.path }];
      assert.contains(
        yield* actions(
          "run",
          "pull",
          "--target",
          machine,
          `targets=${JSON.stringify(targets)}`,
          "--yes",
        ),
        "batchId",
      );

      const pull = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunAction"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(pull.request, { _tag: "Pull", repositoryKey: key, path: copy.path });
      assert.contains(yield* actions("run", "fetch", "--target", machine, "--yes"), "batchId");

      yield* hub.machines.rename({ machineId, customName: "pond" });
      yield* hub.checkouts.apply({
        machineId,
        changed: ["north", "south"].map((group) => ({
          ...copy,
          path: `/work/${group}/pond`,
          identity: { _tag: "Remote", host: "example.test", path: `${group}/pond` },
        })),
        removedPaths: [],
      });
      yield* hub.feed.invalidate;

      for (const args of [
        ["actions", "list", "pull", "--target", "pond"],
        ["repos", "show", "pond"],
      ]) {
        const ambiguous = yield* ChildProcess.make(cliPath, args, { env });
        const errors = yield* ambiguous.stderr.pipe(Stream.decodeText(), Stream.mkString);
        assert.equal<number>(yield* ambiguous.exitCode, 1);
        assert.contains(errors, "remote:example.test/north/pond");
        assert.contains(errors, "remote:example.test/south/pond");

        if (args[0] === "actions") {
          assert.contains(errors, machineId);
        }
      }

      const { revision } = yield* actions("list", "pull", "--target", key).pipe(
        Effect.flatMap(
          Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ revision: Schema.String }))),
        ),
      );

      yield* hub.agents.disconnect(machineId);
      yield* hub.feed.invalidate;

      const disconnected = yield* ChildProcess.make(
        cliPath,
        [
          "actions",
          "run",
          "pull",
          "--target",
          key,
          `targets=${JSON.stringify(targets)}`,
          "--revision",
          revision,
        ],
        { env },
      );

      const errors = yield* disconnected.stderr.pipe(Stream.decodeText(), Stream.mkString);
      assert.contains(errors, "offline");
      assert.equal<number>(yield* disconnected.exitCode, 1);
      assert.match(JSON.parse(errors), { reason: "Unavailable" });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
