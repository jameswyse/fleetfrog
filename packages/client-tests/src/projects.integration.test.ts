import { NodeServices } from "@effect/platform-node";
import { DateTime, Effect, Predicate, Schema, Stream, Struct, Tracer } from "effect";
import { HttpClient, HttpServerResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { execute, installation, installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { ProjectCommand, ProjectReceipt } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connect, serve, reply, success } from "./testCli.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";

test(
  "the project client sends trace headers only when tracing and propagation are enabled",
  liveEffect(() =>
    Effect.gen(function* () {
      const received: string[][] = [];

      const env = yield* serve(({ id }, headers) => {
        received.push(
          Object.keys(headers)
            .filter((key) => key === "traceparent" || key === "b3")
            .toSorted(),
        );

        return success(id, { projects: [], machines: [], repositories: [] });
      });

      const client = yield* makeClient({
        url: env.FLEETFROG_HUB_URL,
        headers: { authorization: "Bearer " + env.FLEETFROG_TOKEN },
      });

      const read = client("ReadProjects", {});
      yield* read.pipe(Effect.withTracerEnabled(false));
      yield* read.pipe(Effect.provideService(Tracer.DisablePropagation, true));
      yield* read.pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));
      yield* read;
      assert.deepEqual(received, [[], [], [], ["b3", "traceparent"]]);
    }),
  ),
);

test(
  "the CLI retries a lost create receipt with the original project and command IDs",
  liveEffect(() =>
    Effect.gen(function* () {
      const requests: ProjectCommand[] = [];

      const env = yield* serve(({ tag, payload, id }) => {
        const command = Schema.decodeUnknownSync(ProjectCommand)({ ...payload, _tag: tag });
        requests.push(command);

        if (requests.length === 1) {
          return HttpServerResponse.empty();
        }

        return success(id, {
          projectId: command.projectId,
          commandId: command.commandId,
          revision: 1,
          status: "Saved",
        });
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(cliProcess(["projects", "create", "Orchard"], { env }));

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
      const { grant, rpc, signIn, scan, machineId } = yield* installationWithMachine;
      const cookie = yield* signIn("owner");
      const { env, id, client } = yield* grant(cookie, "edit");
      yield* scan("backend");
      const projectId = crypto.randomUUID();
      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();
      const create = tools.find((item) => item.name === "projects-create");
      assert(create);

      const created = yield* mcp.callTool({
        tool: create,
        arguments: { name: "Orchard", project: projectId, commandId: crypto.randomUUID() },
      });

      assert.match(created.structuredContent, { revision: 1 });
      yield* execute(client, {
        _tag: "Link",
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/backend",
        purpose: "API",
      });
      const missing = yield* mcp.callTool({ tool: create, arguments: { name: "Orchard" } });
      assert(missing.isError);
      const tool = tools.find((item) => item.name === "projects-show");
      assert(tool);
      const read = mcp.callTool({ tool, arguments: { project: projectId } });
      assert.match((yield* read).structuredContent, {
        links: [{ copies: [{ path: "/private-path/backend", online: false }] }],
      });
      const locate = tools.find((item) => item.name === "projects-find");
      assert(locate);

      const path = "/private-path/backend/src";

      const field = yield* Schema.decodeUnknownEffect(Schema.Struct({ pattern: Schema.String }))(
        locate.inputSchema.properties?.path,
      );

      const pattern = yield* Schema.decodeEffect(Schema.toCodecJson(Schema.RegExp))({
        source: field.pattern,
        flags: "",
      });

      assert(pattern.test(path));
      assert(!pattern.test("/work/\u0085cad"));

      const lookup = mcp.callTool({
        tool: locate,
        arguments: { machine: machineId, path },
      });

      assert.match((yield* lookup).structuredContent, {
        matches: [
          { projectId, links: [{ copies: [{ path: "/private-path/backend", online: false }] }] },
        ],
      });
      yield* scan("backend", "Archive");
      assert.match((yield* lookup).structuredContent, {
        matches: [{ projectId, links: [{ copies: [{ archived: true }] }] }],
      });

      const remote = "https://owner:private-token@example.test/backend.git";
      const byRemote = yield* mcp.callTool({ tool: locate, arguments: { remote } });
      assert.match(byRemote.structuredContent, { matches: [{ projectId }] });
      assert.notContains(JSON.stringify(byRemote), "private-token");
      const twoClues = yield* mcp.callTool({ tool: locate, arguments: { remote, path } });
      assert(twoClues.isError);

      assert.equal((yield* rpc(cookie, { _tag: "Revoke", revision: 1, id })).outcome, "Success");
      const refused = yield* lookup;
      assert(refused.isError);
      assert.contains(JSON.stringify(refused), "Denied");
      assert.notContains(JSON.stringify(refused), "/private-path");
      assert.notContains(JSON.stringify(refused), "Orchard");
      const denied = yield* read;
      assert(denied.isError);
      assert.contains(JSON.stringify(denied), "Denied");
      assert.notContains(JSON.stringify(denied), "Orchard");
      assert.notContains(JSON.stringify(denied), "/private-path/backend");

      const invalid = yield* mcp.callTool({
        tool,
        arguments: { project: "private malformed input" },
      });

      assert(invalid.isError);
      assert.notContains(JSON.stringify(invalid), "private malformed input");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an MCP client reads disk and memory usage percentages, including for an offline machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, machines, feed, machineId, now } = yield* installationWithMachine;
      const { env } = yield* grant(yield* signIn("owner"), "read");
      const { info } = yield* machines.find(machineId);
      assert(info.system);

      const disks = [
        { name: "/", holdsHome: true, totalBytes: 500, freeBytes: 120, purgeableBytes: 30 },
        { name: "crates", holdsHome: false, totalBytes: 9000, freeBytes: 40, purgeableBytes: 0 },
      ];

      const diskReadings = [
        { ...disks[0], usedPercent: 70 },
        { ...disks[1], usedPercent: 100 },
      ];

      yield* machines.rename({ machineId, customName: info.hostname });
      yield* machines.recordUsage({
        machineId,
        usage: {
          cpuUsedShare: 0.5,
          disks,
          memoryUsedBytes: info.system.memoryBytes / 2,
          loadAverage: [1, 1, 1],
          sampledAt: now,
        },
      });
      yield* feed.invalidate;

      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "machines-list");
      assert(tool);

      const read = (input: { readonly machine?: string }) =>
        mcp
          .callTool({ tool, arguments: input })
          .pipe(Effect.map(({ structuredContent }) => structuredContent));

      assert.match(yield* read({ machine: crypto.randomUUID() }), {
        fleetStats: { machines: 0, diskBytes: { machines: 0, total: null } },
        machines: [],
      });
      assert.match(yield* read({ machine: machineId }), {
        fleetStats: { machines: 1, diskBytes: { machines: 1, total: 9500 } },
        machines: [
          { machineId, hostname: /./, usage: { disks: diskReadings, memoryUsedPercent: 50 } },
        ],
      });

      const compared = yield* read({});
      assert.match(compared, {
        fleetStats: {
          machines: 1,
          cpuCores: { machines: 1, total: info.system.cpu.cores },
          memoryBytes: { machines: 1, total: info.system.memoryBytes },
          diskBytes: { machines: 1, total: 9500 },
        },
        machines: [
          {
            machineId,
            includeInFleetStats: true,
            connection: { _tag: "Offline", lastSeenAt: null },
            usage: {
              disks: diskReadings,
              memoryUsedPercent: 50,
              sampledAt: DateTime.formatIso(now),
            },
          },
        ],
      });
      assert.notContains(JSON.stringify(compared), "hostname");

      yield* machines.rename({ machineId, customName: "Workshop" });
      yield* feed.invalidate;
      assert.match(yield* read({}), { machines: [{ label: "Workshop", hostname: info.hostname }] });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(
        cliProcess(["machines", "list", "--machine", "Workshop", "--json"], { env }),
      );

      assert.match(JSON.parse(output), { fleetStats: { machines: 1, diskBytes: { total: 9500 } } });

      yield* machines.recordConnection({ machineId, info: { ...info, agentCommit: "0a1b2c3d4" } });
      yield* feed.invalidate;
      assert.match(yield* read({ machine: machineId }), {
        machines: [{ agentVersion: "1.0.0", agentCommit: "0a1b2c3d4" }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an MCP client finds the copies with unfinished work, only in the projects it can read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, checkouts, feed, machines, machineId, now } =
        yield* installationWithMachine;

      const owner = yield* signIn("owner");
      const { env, client } = yield* grant(owner, "edit");
      const nothing = { items: [], total: 0 };

      const tip = (sha: string, localCommits: number) => ({
        sha,
        subject: "Prune",
        committedAt: now,
        merged: false,
        pushed: localCommits === 0,
        localCommits,
      });

      const git: GitStatus = {
        head: { _tag: "Branch", name: "main", upstream: null },
        operation: null,
        lastCommit: null,
        changed: nothing,
        untracked: nothing,
        stashes: nothing,
        branches: nothing,
        defaultBranch: "main",
        deletedBranches: nothing,
        droppedStashes: nothing,
        worktrees: [],
        lastFetchedAt: null,
      };

      const copy = (
        repository: string,
        folder: string,
        details: { readonly git?: Partial<GitStatus> } & Partial<Checkout> = {},
      ): Checkout => {
        const { git: changes, ...checkout } = details;

        return {
          identity: { _tag: "Remote", host: "example.test", path: repository },
          directoryName: folder,
          path: `/work/${folder}`,
          originUrl: null,
          worktree: { _tag: "Main" },
          placement: { _tag: "Repositories" },
          github: null,
          scannedAt: now,
          status: { _tag: "Read", git: { ...git, ...changes } },
          ...checkout,
        };
      };

      const orchardGit: Partial<GitStatus> = {
        head: {
          _tag: "Branch",
          name: "pears",
          upstream: { name: "origin/pears", ahead: 0, behind: 3, gone: false },
        },
        changed: {
          items: [
            { path: "secret-plan.txt", originalPath: null, staged: "U", unstaged: "U" },
            { path: "added-twice.ts", originalPath: null, staged: "A", unstaged: "A" },
            { path: "pear.ts", originalPath: null, staged: ".", unstaged: "M" },
          ],
          total: 3,
        },
        untracked: { items: ["new.ts"], total: 1 },
        stashes: { items: [{ index: 0, message: "Later", sha: null }], total: 1 },
        operation: "merge",
      };

      const landed = { items: [{ name: "merged", upstream: null, tip: tip("aaa", 2) }], total: 1 };

      const github: Checkout["github"] = {
        defaultBranch: "main",
        remoteSha: "ccc",
        trackingSha: null,
        pullRequests: [],
        mergedPullRequests: [
          { number: 4, url: "https://example.test/4", branch: "merged", sha: "aaa" },
        ],
        checkedAt: now,
      };

      yield* checkouts.replace({
        machineId,
        checkouts: [
          copy("orchard", "orchard", { git: orchardGit }),
          copy("orchard", "orchard-tree", {
            worktree: { _tag: "Linked", mainPath: "/work/orchard" },
            git: { stashes: { items: [], total: 1 } },
          }),
          copy("orchard", "bare-tree", {
            worktree: { _tag: "Linked", mainPath: "/work/orchard.git" },
          }),
          copy("orchard", "old-orchard", {
            placement: { _tag: "Archive", originalPath: null, archivedAt: null },
            status: { _tag: "Failed", message: "Unreadable" },
          }),
          copy("cellar", "cellar", {
            git: {
              branches: {
                items: [
                  { name: "merged", upstream: null, tip: tip("aaa", 2) },
                  { name: "racking", upstream: null, tip: tip("bbb", 1) },
                ],
                total: 2,
              },
            },
            github,
          }),
          copy("cellar", "cellar-tree", {
            worktree: { _tag: "Linked", mainPath: "/work/cellar" },
            git: {
              head: { _tag: "Branch", name: "racking", upstream: null },
              branches: {
                items: [{ name: "racking", upstream: null, tip: tip("bbb", 1) }],
                total: 1,
              },
            },
          }),
          copy("crowd", "crowd", {
            git: {
              branches: {
                items: [{ name: "racking", upstream: null, tip: tip("bbb", 1) }],
                total: 201,
              },
            },
          }),
          copy("crowd", "crowd-loose", {
            worktree: { _tag: "Linked", mainPath: "/work/crowd" },
            git: { head: { _tag: "Detached", unpushedCommits: 2 } },
          }),
          copy("crowd", "crowd-released", {
            worktree: { _tag: "Linked", mainPath: "/work/crowd" },
            git: { head: { _tag: "Detached", unpushedCommits: 0 } },
          }),
          copy("tidy", "landed", {
            git: {
              head: {
                _tag: "Branch",
                name: "merged",
                upstream: { name: "origin/main", ahead: 2, behind: 1, gone: false },
              },
              branches: landed,
            },
            github,
          }),
          copy("tidy", "tidy", {
            git: {
              head: {
                _tag: "Branch",
                name: "main",
                upstream: { name: "origin/main", ahead: 0, behind: 9, gone: false },
              },
            },
          }),
        ],
      });
      yield* feed.invalidate;

      const askWith = Effect.fnUntraced(function* (settings: Record<string, string>) {
        const mcp = yield* connect(settings);
        const tool = (yield* mcp.listTools()).find((item) => item.name === "repos-local");
        assert(tool);

        return (input: { readonly machine?: string; readonly repo?: string }) =>
          mcp
            .callTool({ tool, arguments: input })
            .pipe(Effect.map(({ structuredContent }) => structuredContent));
      });

      const ask = yield* askWith(env);

      const cleanTree = {
        uncommitted: 0,
        conflicts: 0,
        operation: null,
        ahead: null,
        behind: null,
      };

      const orchard = {
        key: "remote:example.test/orchard",
        copies: [
          {
            machineId,
            path: "/work/orchard",
            branch: "pears",
            archived: false,
            state: {
              uncommitted: 4,
              conflicts: 2,
              operation: "merge",
              ahead: 0,
              behind: 3,
              stashes: 1,
              unpushedBranches: 0,
            },
          },
          { path: "/work/old-orchard", archived: true, state: null },
        ],
      };

      const everything = yield* ask({});
      assert.notContains(JSON.stringify(everything), "secret-plan");
      assert.match(everything, {
        repositories: [
          {
            key: "remote:example.test/cellar",
            copies: [
              {
                state: {
                  ...cleanTree,
                  stashes: 0,
                  unpushedBranches: 1,
                  unpushedBranchNames: ["racking"],
                },
              },
              { path: "/work/cellar-tree", state: { ...cleanTree, ahead: 1 } },
            ],
          },
          {
            copies: [
              { state: { ...cleanTree, stashes: 0, unpushedBranches: null } },
              { path: "/work/crowd-loose", branch: null, state: { ...cleanTree, ahead: 2 } },
            ],
          },
          orchard,
        ],
        clean: 5,
      });
      assert.match(yield* ask({ machine: machineId }), { clean: 5 });
      assert.deepEqual(yield* ask({ machine: crypto.randomUUID() }), {
        repositories: [],
        clean: 0,
      });

      const repo = "remote:example.test/orchard";
      const elsewhere = yield* ask({ repo, machine: crypto.randomUUID() });
      assert.match(elsewhere, { repositories: [], clean: 0, unfinishedElsewhere: [/./] });
      const here = yield* ask({ repo, machine: machineId });
      assert(!Predicate.hasProperty(here, "unfinishedElsewhere"));

      const projectId = crypto.randomUUID();
      const ids = () => ({ projectId, commandId: crypto.randomUUID() });
      yield* execute(client, { _tag: "Create", ...ids(), name: "Orchard" });
      yield* execute(client, {
        _tag: "Link",
        ...ids(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();

      const linksFrom = Effect.fnUntraced(function* (name: string, args: Schema.JsonObject) {
        const tool = tools.find((item) => item.name === name);
        assert(tool);

        const { structuredContent } = yield* mcp.callTool({ tool, arguments: args });

        return structuredContent;
      });

      const mainClones = {
        copies: [
          { path: "/work/bare-tree" },
          { path: "/work/orchard" },
          { path: "/work/old-orchard" },
        ],
        worktrees: 1,
      };

      const remote = "https://example.test/orchard.git";
      assert.match(yield* linksFrom("projects-show", { project: projectId }), {
        links: [mainClones],
      });
      assert.match(yield* linksFrom("projects-find", { remote }), {
        matches: [{ links: [mainClones] }],
      });

      const everyCopy = { copies: [{}, {}, { path: "/work/orchard-tree" }, {}] };
      assert.match(yield* linksFrom("projects-show", { project: projectId, worktrees: true }), {
        links: [everyCopy],
      });
      assert.match(yield* linksFrom("projects-find", { path: "/work/orchard-tree/src" }), {
        matches: [{ links: [{ copies: [{ path: "/work/orchard-tree" }] }] }],
      });

      const limited = yield* askWith((yield* grant(owner, "read", [projectId])).env);
      const seen = yield* limited({});
      assert.match(seen, { repositories: [orchard], clean: 2 });
      assert.notContains(JSON.stringify(seen), "cellar");

      yield* checkouts.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: ["/work/orchard", "/work/tidy"],
      });
      yield* feed.invalidate;

      const reading = { unavailable: true, observedAt: DateTime.formatIso(now) };

      const stale = {
        clean: 4,
        repositories: [
          {},
          {},
          { copies: [{ ...reading, path: "/work/orchard", state: { uncommitted: 4 } }, {}] },
          { copies: [{ ...reading, path: "/work/tidy", state: { uncommitted: 0 } }] },
        ],
      };

      assert.match(yield* ask({}), stale);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const result = yield* spawner.string(cliProcess(["repos", "local"], { env }));

      assert.match(JSON.parse(result), stale);

      const pulls = yield* spawner.string(
        cliProcess(
          [
            "repos",
            "pulls",
            "--page",
            "0",
            "--sort",
            "comments",
            "--direction",
            "asc",
            "--group-by-repo",
            "false",
          ],
          {
            env,
          },
        ),
      );

      assert.match(JSON.parse(pulls), { rows: [] });

      const other = MachineId.make(crypto.randomUUID());
      const { info } = yield* machines.find(machineId);
      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: other,
        tokenHash: other,
        info: { ...info, hostname: "spare", prettyName: null },
        pairedAt: now,
        discoveryRoots: [],
      });
      yield* machines.rename({ machineId, customName: "studio" });
      yield* feed.invalidate;
      assert.match(yield* ask({ repo, machine: other }), { unfinishedElsewhere: ["studio"] });

      yield* machines.rename({ machineId: other, customName: "studio" });
      yield* feed.invalidate;
      const ambiguous = { unfinishedElsewhere: [`studio (${machineId})`] };
      assert.match(yield* ask({ repo, machine: other }), ambiguous);
      assert.match(yield* linksFrom("repos-list", { repo, machine: other }), ambiguous);

      yield* checkouts.apply({
        machineId: other,
        changed: [copy("orchard", "spare")],
        removedPaths: [],
      });
      yield* feed.invalidate;
      assert.match(yield* ask({ repo, machine: other }), ambiguous);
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
      yield* execute(client, {
        _tag: "Create",
        projectId,
        commandId: crypto.randomUUID(),
        name: "Orchard",
      });
      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "projects-link");
      assert(tool);
      const linkId = crypto.randomUUID();
      const commandId = crypto.randomUUID();
      const input = { project: projectId, key: "remote:example.test/backend", linkId, commandId };

      for (const id of ["linkId", "commandId"] as const) {
        assert((yield* mcp.callTool({ tool, arguments: Struct.omit(input, [id]) })).isError);
      }

      const link = mcp.callTool({ tool, arguments: input });
      const { structuredContent: receipt } = yield* link;
      assert.match(receipt, { status: "Saved", commandId, revision: 2 });
      yield* execute(client, {
        _tag: "Unlink",
        projectId,
        commandId: crypto.randomUUID(),
        linkId,
        revision: 2,
      });
      assert.deepEqual((yield* link).structuredContent, receipt);
      assert.deepEqual((yield* client("ReadProjects", {})).projects[0]?.links, []);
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

      const env = yield* serve(({ id, tag }) =>
        tag === "Actions"
          ? success(id, { areas: [] })
          : ++calls === 1
            ? HttpServerResponse.empty()
            : reply(id, { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "Denied" } }] }),
      );

      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "projects-create");
      assert(tool);

      const result = yield* mcp.callTool({
        tool,
        arguments: { name: "Orchard", project: projectId, commandId },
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

test(
  "a hub defect stays out of MCP framing and CLI diagnostics",
  liveEffect(() =>
    Effect.gen(function* () {
      const message = "private runner detail";

      const env = yield* serve(({ id }) =>
        reply(id, {
          _tag: "Failure",
          cause: [{ _tag: "Die", defect: { name: "Error", message } }],
        }),
      );

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const input = [
        {
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
        { method: "notifications/initialized" },
        { id: 2, method: "tools/call", params: { name: "projects-list", arguments: {} } },
      ]
        .map((request) => JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n")
        .join("");

      const output = yield* spawner.string(
        cliProcess(["mcp"], {
          env,
          stdin: Stream.make(new TextEncoder().encode(input)),
        }),
        { includeStderr: true },
      );

      assert.notContains(output, message);

      const replies = yield* Schema.decodeEffect(
        Schema.Array(Schema.fromJsonString(Schema.JsonObject)),
      )(output.trim().split("\n"));

      assert.match(replies, [
        { id: 1 },
        { id: 2, result: { isError: true, content: [{ text: /InternalError/ }] } },
      ]);

      const cli = yield* spawner.string(cliProcess(["projects", "list"], { env }), {
        includeStderr: true,
      });

      assert.notContains(cli, message);
      assert.match(JSON.parse(cli), { reason: "InternalError" });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI reports a refused edit to a reader without disclosing the token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn } = yield* installation;
      const { env } = yield* grant(yield* signIn("owner"), "read");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const child = yield* spawner.spawn(
        cliProcess(["projects", "rename", crypto.randomUUID(), "Orchard", "--revision", "1"], {
          env,
        }),
      );

      const [code, stdout, stderr] = yield* Effect.all(
        [
          child.exitCode,
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      );

      assert(!stdout.includes(env.FLEETFROG_TOKEN));
      assert(!stderr.includes(env.FLEETFROG_TOKEN));
      assert(code === 1);
      assert.equal(stdout, "");
      const [ids, error] = stderr.trim().split("\n");
      assert(ids && error);
      assert.match(JSON.parse(error), { reason: "Denied" });
      yield* Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            commandId: ProjectCommand.cases.Rename.fields.commandId,
          }),
        ),
      )(ids);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "CLI references reach a fresh MCP client and require the observed revision and a current edit grant",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, rpc } = yield* installation;
      const owner = yield* signIn("owner");
      const { client, env, id } = yield* grant(owner, "edit");
      const reader = yield* grant(owner, "read");
      const projectId = crypto.randomUUID();
      const linkId = crypto.randomUUID();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const created = yield* spawner.string(
        cliProcess(["projects", "create", "Orchard", "--project", projectId], {
          env,
        }),
      );

      assert.match(JSON.parse(created), { revision: 1 });

      const project = yield* spawner.string(cliProcess(["projects", "show", projectId], { env }));

      assert.match(JSON.parse(project), { projectId, name: "Orchard", references: [] });

      const reference = {
        linkId,
        target: { _tag: "AwsAccount", accountId: "012345678901", region: "ap-southeast-2" },
        label: "Orchard staging",
        resource: "API",
        environment: "staging",
        purpose: "Deploy",
      } as const;

      const receipt = yield* spawner.string(
        cliProcess(
          [
            "projects",
            "add-reference",
            projectId,
            "--link-id",
            linkId,
            "--target",
            JSON.stringify(reference.target),
            "--label",
            reference.label,
            "--resource",
            "API",
            "--environment",
            "staging",
            "--purpose",
            "Deploy",
          ],
          { env },
        ),
      );

      assert.match(JSON.parse(receipt), { status: "Saved", revision: 2 });

      const duplicate = {
        ...reference,
        _tag: "AddReference",
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        purpose: "Replace",
      } as const;

      assert.equal((yield* execute(client, duplicate)).status, "Unchanged");
      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();

      const call = (name: string, args: Schema.JsonObject) => {
        const tool = tools.find((item) => item.name === name);
        assert(tool);

        return mcp.callTool({ tool, arguments: args });
      };

      assert.match((yield* call("projects-show", { project: projectId })).structuredContent, {
        references: [{ ...reference, revision: 2 }],
      });

      const edit = {
        ...reference,
        projectId,
        commandId: crypto.randomUUID(),
        revision: 2,
        label: "Test API",
      };

      assert.equal(
        (yield* Effect.flip(execute(reader.client, { _tag: "EditReference", ...edit })))._tag,
        "Denied",
      );
      const { projectId: editProjectId, ...editFields } = edit;
      const editInput = { ...editFields, project: editProjectId };
      const update = call("projects-edit-reference", editInput);
      const saved = (yield* update).structuredContent;
      assert.match(saved, { status: "Saved", revision: 3 });
      const stale = { ...editInput, commandId: crypto.randomUUID() };
      assert.contains(JSON.stringify(yield* call("projects-edit-reference", stale)), "Conflict");
      const remove = { project: projectId, linkId, revision: 2, commandId: crypto.randomUUID() };
      assert.contains(JSON.stringify(yield* call("projects-remove-reference", remove)), "Conflict");
      assert.match((yield* reader.client("ReadProjects", {})).projects[0]?.references, [
        { label: "Test API" },
      ]);
      assert.match(
        (yield* call("projects-remove-reference", {
          ...remove,
          revision: 3,
          commandId: crypto.randomUUID(),
        })).structuredContent,
        { status: "Saved" },
      );
      assert.deepEqual((yield* update).structuredContent, saved);
      assert.match(
        (yield* call("projects-add-reference", {
          ...reference,
          project: projectId,
          commandId: crypto.randomUUID(),
        })).structuredContent,
        { status: "Unchanged" },
      );
      assert.deepEqual((yield* reader.client("ReadProjects", {})).projects[0]?.references, []);

      const services = [crypto.randomUUID(), crypto.randomUUID()];

      for (const [index, service] of services.entries()) {
        yield* execute(client, {
          ...duplicate,
          commandId: crypto.randomUUID(),
          linkId: service,
          label: `Board ${index}`,
          target: { _tag: "JiraBoard", site: "orchard.example.test", boardId: String(index + 1) },
        });
      }

      const reversed = services.toReversed();

      const ordered = yield* spawner.string(
        cliProcess(["projects", "order-services", projectId, reversed.join(",")], { env }),
      );

      assert.match(JSON.parse(ordered), { status: "Saved" });
      const [changed] = (yield* reader.client("ReadProjects", {})).projects;
      assert(changed);
      assert.deepEqual(
        changed.references.map((ref) => ref.linkId),
        reversed,
      );

      const order = {
        project: projectId,
        revision: changed.revision,
        commandId: crypto.randomUUID(),
        linkIds: services,
      };

      assert.match((yield* call("projects-order-services", order)).structuredContent, {
        status: "Saved",
      });
      assert.deepEqual(
        (yield* reader.client("ReadProjects", {})).projects[0]?.references.map((ref) => ref.linkId),
        services,
      );

      yield* rpc(owner, { _tag: "Revoke", revision: 1, id });
      assert.contains(JSON.stringify(yield* update), "Denied");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "CLI and live MCP lookups share only the chosen project's folder even on a shared machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, rpc, machineId, scan } = yield* installationWithMachine;
      const owner = yield* signIn("owner");
      const { client } = yield* grant(owner, "edit");
      yield* scan("unlinked");

      const create = Effect.fnUntraced(function* (name: string) {
        const projectId = crypto.randomUUID();
        yield* execute(client, { _tag: "Create", commandId: crypto.randomUUID(), projectId, name });
        yield* execute(client, {
          _tag: "AddReference",
          projectId,
          commandId: crypto.randomUUID(),
          linkId: crypto.randomUUID(),
          target: { _tag: "Folder", machineId, path: "/work" },
          label: name,
          purpose: name,
        });

        return projectId;
      });

      const orchard = yield* create("Orchard");
      const privateId = yield* create("Personal");

      const { id, env } = yield* grant(owner, "read", [orchard]);

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const list = yield* spawner.string(cliProcess(["projects", "list"], { env }));

      assert.deepEqual(yield* Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject))(list), {
        projects: [{ projectId: orchard, name: "Orchard", revision: 2, repos: 0 }],
      });
      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find((item) => item.name === "projects-find");
      assert(tool);
      const locate = mcp.callTool({ tool, arguments: { machine: machineId, path: "/work/src" } });
      assert.match((yield* locate).structuredContent, {
        matches: [{ projectId: orchard, references: [{ label: "Orchard" }] }],
      });

      const saved = yield* rpc(owner, {
        _tag: "Update",
        id,
        label: "Personal only",
        historyRead: false,
        projects: [privateId],
        revision: 1,
      });

      assert.equal(saved.outcome, "Success");
      assert.match((yield* locate).structuredContent, {
        matches: [{ projectId: privateId, references: [{ label: "Personal" }] }],
      });
      assert.equal((yield* rpc(owner, { _tag: "Revoke", revision: 2, id })).outcome, "Success");
      assert((yield* locate).isError);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
