import { randomUUID } from "node:crypto";

import { NodeServices } from "@effect/platform-node";
import { Effect, Option, Predicate, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation, installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connect } from "./testCli.ts";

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

      const run = (...args: string[]) => spawner.string(cliProcess(args, { env }));

      for (const [area, field] of [
        ["account", "link=true"],
        ["github", "owner=null"],
        ["tailscale", "connect=true"],
        ["sandboxes", "provider=boat"],
        ["backups", "encrypted=true"],
      ] as const) {
        const result = yield* run("settings", "set", area, field, "--yes");
        assert(result.includes("ApprovalRequested"), area);
        assert(result.includes("/approve/"));
      }

      yield* run(
        "settings",
        "set",
        "preferences",
        "fahrenheit=true",
        'fleet={"compact":true}',
        "--yes",
      );
      const list = (yield* mcp.listTools()).find((tool) => tool.name === "actions-list");
      assert(list);
      const preferences = yield* mcp.callTool({ tool: list, arguments: { area: "preferences" } });
      assert.match(preferences.structuredContent, {
        current: { fahrenheit: true, fleet: { compact: true } },
        inputs: {
          SetDisplay: {
            properties: { sessions: { properties: { columnOrder: { type: "array" } } } },
          },
        },
      });

      const admin = yield* grant(owner, "read");
      yield* rpc(owner, {
        _tag: "Update",
        id: admin.id,
        revision: 1,
        projects: "all",
        historyRead: false,
        settingsWrite: true,
        label: "Workshop admin",
      });

      yield* spawner.string(
        cliProcess(["settings", "set", "sign-in", "disable-gravatar=true", "--yes"], {
          env: admin.env,
        }),
      );

      for (const [area, ...fields] of [
        ["users", "email=ivy@example.test", "display-name=Ivy", "set-password=true"],
        ["sign-in", "enable-gravatar=true"],
        ["pairing", "purpose=null", 'features={"sessions":true,"repositories":true}'],
      ] as const) {
        const result = yield* spawner.string(
          cliProcess(["settings", "set", area, ...fields, "--yes"], { env: admin.env }),
        );

        assert(result.includes("/approve/"), area);
      }

      const editor = yield* grant(owner, "edit");
      const projectId = randomUUID();
      yield* editor.client("Create", { projectId, name: "Orchard", commandId: randomUUID() });

      const { recordId } = yield* editor.client("Record", {
        projectId,
        commandId: randomUUID(),
        kind: "result",
        title: "Checked the timers",
      });

      const confirm = yield* spawner.string(
        cliProcess(["settings", "set", "confirm-result", "--target", recordId, "--yes"], {
          env: editor.env,
        }),
      );

      assert(confirm.includes("/approve/"));

      const typo = yield* cliProcess(["settings", "list", "scannning"], { env });
      assert.equal<number>(yield* typo.exitCode, 2);

      for (const args of [
        ["githbu-seconds=1800", "--yes"],
        ["github-seconds", "--yes"],
        ["github-seconds=1800"],
      ]) {
        const invalid = yield* cliProcess(["settings", "set", "scanning", ...args], { env });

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
  "excluding a machine from the CLI changes the totals returned by MCP",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc, machineId } = yield* installationWithMachine;
      const owner = yield* signIn("owner");
      const { id, env } = yield* grant(owner, "read");
      yield* rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        projects: "all",
        historyRead: false,
        settingsWrite: true,
        label: "Workshop",
      });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* spawner.string(
        cliProcess(
          [
            "settings",
            "set",
            "machines",
            "--target",
            machineId,
            "include-in-fleet-stats=false",
            "--yes",
          ],
          { env },
        ),
      );
      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find(({ name }) => name === "machines-list");
      assert(tool);
      const result = yield* mcp.callTool({ tool, arguments: {} });
      assert.match(result.structuredContent, {
        fleetStats: { machines: 0 },
        machines: [{ machineId, includeInFleetStats: false }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an editor can read earlier decisions, correct a problem and request its dismissal from the CLI",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn } = yield* installation;
      const { env, client } = yield* grant(yield* signIn("gardener", "user"), "edit");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const run = (...args: string[]) => spawner.string(cliProcess(args, { env }));
      const projectId = randomUUID();
      yield* client("Create", { projectId, name: "Orchard", commandId: randomUUID() });

      const decide = (title: string, replaces?: string) =>
        client("Record", {
          projectId,
          kind: "decision",
          title,
          commandId: randomUUID(),
          ...(replaces && { replaces }),
        });

      const first = yield* decide("Use copper");
      yield* decide("Use brass", first.recordId);
      assert.notContains(yield* run("projects", "show", "Orchard"), "Use copper");
      assert.contains(yield* run("projects", "show", "Orchard", "--earlier"), "Use copper");

      const { recordId } = yield* client("ReportProblem", {
        projectId,
        commandId: randomUUID(),
        title: "Leak",
      });

      const edit = (...args: string[]) =>
        run("settings", "set", "problem", "--target", recordId, ...args, "--yes");

      yield* edit("title=Hose leaks", "workaround=null");
      assert.match(yield* client("ReadProblems", { projectId }), [
        { title: "Hose leaks", reports: 1 },
      ]);
      assert.contains(yield* edit("dismiss=true"), "/approve/");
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
        spawner.string(cliProcess(["actions", ...args], { env }));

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

      const offline = yield* cliProcess(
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

      assert.contains(
        yield* actions("list", "clone", "--target", "github:Acme/Books"),
        "remote:github.com/acme/books",
      );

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

      const other = MachineId.make(crypto.randomUUID());
      const { info } = yield* hub.machines.find(machineId);
      yield* hub.machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: other,
        tokenHash: other,
        info: { ...info, hostname: "spare", prettyName: null },
        pairedAt: hub.now,
        discoveryRoots: [],
      });
      yield* hub.agents
        .connect({
          machineId: other,
          capabilities: {
            allowedTiers: ["git"],
            policyReadable: true,
            updatesItself: false,
            checksGitState: true,
          },
        })
        .pipe(Effect.asVoid);
      yield* hub.checkouts.apply({
        machineId: other,
        changed: [{ ...copy, status: { _tag: "Read", git } }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;

      const scoped = yield* Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            revision: Schema.String,
            current: Schema.Array(Schema.Struct({ machineId: Schema.String })),
          }),
        ),
      )(yield* actions("list", "pull", "--target", "orchard", `machine-id=${machine}`));

      assert.deepEqual(scoped.current, [{ machineId }]);
      assert.contains(
        yield* actions(
          "run",
          "pull",
          "--target",
          "orchard",
          `machine-id=${machine}`,
          "--revision",
          scoped.revision,
          "--yes",
        ),
        "batchId",
      );

      const differentMachine = yield* cliProcess(
        [
          "actions",
          "run",
          "pull",
          "--target",
          "orchard",
          `machine-id=${other}`,
          "--revision",
          scoped.revision,
          "--yes",
        ],
        { env },
      );

      const refused = yield* differentMachine.stderr.pipe(Stream.decodeText(), Stream.mkString);
      assert.equal<number>(yield* differentMachine.exitCode, 1);
      assert.contains(refused, "This changed since you read it");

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
        const ambiguous = yield* cliProcess(args, { env });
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

      const disconnected = yield* cliProcess(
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

test(
  "the CLI names machines for admin actions and waits for an inspection",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const owner = yield* hub.signIn("owner");
      const { id, env, client } = yield* hub.grant(owner, "read");
      const { machineId } = hub;
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        label: "Workshop",
        historyRead: false,
        projects: "all",
        fleetActions: true,
      });

      const commands = yield* hub.agents.connect({
        machineId,
        capabilities: {
          allowedTiers: ["cleanup", "update"],
          policyReadable: true,
          updatesItself: true,
          measuresDiskUse: true,
        },
      });

      yield* hub.scan("orchard");
      yield* hub.machines.rename({ machineId, customName: "pond" });
      yield* hub.machines.setDiscoveryRoots({ machineId, roots: ["/private-path"] });
      yield* hub.feed.invalidate;

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const actions = (...args: string[]) =>
        spawner
          .string(cliProcess(["actions", ...args], { env }))
          .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))));

      const inspecting = yield* cliProcess(
        [
          "actions",
          "run",
          "inspect",
          "--target",
          "orchard",
          "machine-id=pond",
          "path=/private-path/backend",
          "--yes",
        ],
        { env },
      );

      const asked = yield* commands.pipe(
        Stream.filter((command) => command._tag === "Inspect"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      const target = repositoryKey({ _tag: "Remote", host: "example.test", path: "orchard" });
      const { revision } = yield* client("Actions", { area: "inspect", target });
      assert(revision);

      const { result } = yield* client("Act", {
        action: "Inspect",
        input: { target, machineId, path: asked.path },
        revision,
      });

      assert(Predicate.hasProperty(result, "inspectionId"));
      assert(Predicate.isString(result.inspectionId));
      assert.match(
        (yield* client("Actions", { area: "inspection", target: result.inspectionId })).current,
        { state: "Checking" },
      );
      yield* hub.agent.ReportInspection(
        {
          requestId: asked.requestId,
          result: { _tag: "Failed", message: "Git can't read this repository." },
        },
        hub.asMachine,
      );

      const problem = yield* inspecting.stderr.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))),
      );

      assert.match(problem, {
        reason: "Failed",
        inspectionId: Schema.is(Schema.String),
        message: "Git can't read this repository.",
      });
      assert.equal<number>(yield* inspecting.exitCode, 1);

      assert.match(yield* actions("run", "disk-use", "--target", "pond", "change=Start", "--yes"), {
        applied: "MeasureDiskUse",
      });
      assert.match(yield* actions("list", "disk-use-copies", "--target", "pond"), {
        current: { machineId, total: 0 },
      });
      assert.match(
        yield* actions(
          "run",
          "folders",
          "--target",
          "pond",
          "change=Remove",
          "path=/private-path",
          "--yes",
        ),
        { result: { filesDeleted: 0, stopsTracking: { total: 1 } } },
      );
      assert.match(yield* actions("list", "update-agent", "--target", "pond"), {
        current: { machines: [{ machineId }] },
      });
      assert.match(yield* actions("run", "update-agent", "--target", "all", "--yes"), {
        result: { restarting: [{ machineId, name: "pond" }] },
      });
      yield* hub.machines.setArchiveFolder({ machineId, folder: "/archive" });
      yield* hub.feed.invalidate;
      assert.match(yield* actions("run", "archive", "--target", "pond", "--yes"), {
        applied: "Archive",
        batchId: Schema.is(Schema.String),
      });
      assert.match(yield* actions("list", "archive", "--target", "orchard"), {
        current: [{ machineId, movesTo: "/archive/backend" }],
      });
      assert.match(yield* actions("list", "forget", "--target", "pond"), {
        current: { machineId, copies: [] },
      });
      const [checkout] = (yield* hub.checkouts.onMachine(machineId)).values();
      assert(checkout);
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...checkout, path: "/private-path/second-copy" }],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;

      const ambiguous = yield* cliProcess(
        ["actions", "run", "archive", "--target", "orchard", "--yes"],
        { env, stderr: "pipe" },
      );

      const error = yield* ambiguous.stderr.pipe(Stream.decodeText(), Stream.mkString);
      assert.equal<number>(yield* ambiguous.exitCode, 2);
      assert.contains(error, "/private-path/backend");
      assert.contains(error, "/private-path/second-copy");
      const copies = JSON.stringify([{ machineId, path: "/private-path/second-copy" }]);
      assert.match(
        yield* actions("run", "archive", "--target", "orchard", `copies=${copies}`, "--yes"),
        { applied: "Archive", batchId: Schema.is(Schema.String) },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
