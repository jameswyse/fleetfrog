import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { RecordReceipt } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, connect } from "./testCli.ts";

test(
  "CLI and MCP locate return only current records after an editor replaces a result",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant } = yield* installation;
      const { env, client } = yield* grant(yield* signIn("owner"), "edit");
      const projectId = crypto.randomUUID();
      yield* client("Create", { projectId, commandId: crypto.randomUUID(), name: "Orchard" });
      yield* client("Link", {
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "API",
      });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const cli = (...args: string[]) =>
        spawner.string(ChildProcess.make(process.execPath, [cliPath, ...args], { env }));

      const receipt = yield* Schema.decodeEffect(Schema.fromJsonString(RecordReceipt))(
        yield* cli(
          "record",
          "--project-id",
          projectId,
          "--kind",
          "result",
          "--title",
          "The lid fits",
        ),
      );

      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();
      const record = tools.find((t) => t.name === "record");
      const locate = tools.find((t) => t.name === "locate");
      assert(record && locate);
      const remote = "https://example.test/orchard.git";
      const matches = mcp.callTool({ tool: locate, arguments: { remote } });
      assert.match((yield* matches).structuredContent, {
        matches: [{ projectId, records: [{ recordId: receipt.recordId, confirmedAt: null }] }],
      });

      const input = {
        projectId,
        commandId: crypto.randomUUID(),
        kind: "result",
        title: "The lid jams when cold",
        replaces: receipt.recordId,
      };

      assert(
        (yield* mcp.callTool({ tool: record, arguments: { ...input, confirmedAt: "now" } }))
          .isError,
      );
      assert.match((yield* mcp.callTool({ tool: record, arguments: input })).structuredContent, {
        status: "Recorded",
      });
      const found = yield* cli("locate", "--remote", remote);
      assert.contains(found, input.title);
      assert.notContains(found, receipt.recordId);
      assert.match((yield* matches).structuredContent, {
        matches: [{ records: [{ title: input.title }] }],
      });
      assert.match(JSON.parse(yield* cli("read", "--project-id", projectId)), {
        projectId,
        records: [{ title: input.title }],
        problems: [],
        moreProblems: 0,
        libraryItems: 0,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
