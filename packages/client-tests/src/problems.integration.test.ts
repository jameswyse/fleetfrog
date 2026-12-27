import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { RecordReceipt } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, connectToHub } from "./testCli.ts";

test(
  "an agent that looks up a project gets the workarounds it still needs, and can report, count and fix problems",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const dashboard = yield* makeClient({ url, headers: { cookie } });
      const { env, client } = yield* grant(cookie, "edit");
      const projectId = crypto.randomUUID();
      yield* client("Create", { projectId, commandId: crypto.randomUUID(), name: "Orchard" });
      yield* client("Link", {
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const report = (title: string) =>
        spawner
          .string(
            ChildProcess.make(
              cliPath,
              ["problems", "report", title, "--project", projectId, "--workaround", "Run it twice"],
              { env },
            ),
          )
          .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(RecordReceipt))));

      const [seed, guide] = yield* Effect.all(
        [report("The seed script fails"), report("The guide is out of date")],
        { concurrency: 2 },
      );

      const mcp = yield* connectToHub(env);
      const tools = yield* mcp.listTools();

      const call = Effect.fnUntraced(function* (name: string, input: Schema.JsonObject) {
        const tool = tools.find((listed) => listed.name === name);
        assert(tool);

        return yield* mcp.callTool({ tool, arguments: input });
      });

      const located = call("projects-find", { remote: "example.test/orchard" });
      const change = () => ({ projectId, commandId: crypto.randomUUID() });
      const mcpChange = () => ({ project: projectId, commandId: crypto.randomUUID() });
      const again = () => call("problems-report", { ...mcpChange(), problem: seed.recordId });

      yield* again();
      yield* dashboard("CloseProblem", { ...change(), problem: seed.recordId, as: "dismissed" });
      const reworded = { title: "The seed script needs a database", workaround: "Start it first" };
      const edit = { ...change(), problem: seed.recordId, ...reworded };
      const { projectId: editProjectId, ...editFields } = edit;
      const editInput = { ...editFields, project: editProjectId };
      const refused = yield* call("problems-report", editInput);
      assert(refused.isError);
      assert.contains(JSON.stringify(refused.content), "problem without title for a known one");
      yield* dashboard("ReportProblem", edit);
      const known = { title: "The guide is out of date", workaround: "Run it twice", reports: 1 };
      assert.match((yield* located).structuredContent, {
        matches: [
          {
            problems: [
              { problemId: guide.recordId, ...known, status: "open" },
              {
                problemId: seed.recordId,
                ...reworded,
                reports: 2,
                status: "dismissed",
              },
            ],
            moreProblems: 0,
          },
        ],
      });

      const target = { ...mcpChange(), problem: guide.recordId };
      const withoutNote = yield* call("problems-fix", target);
      assert(withoutNote.isError);
      assert.contains(JSON.stringify(withoutNote.content), "note: Required");
      const fix = { ...target, note: "Rewrote the guide" };
      assert.match((yield* call("problems-fix", fix)).structuredContent, { status: "Recorded" });
      assert.match((yield* located).structuredContent, {
        matches: [{ problems: [{ problemId: seed.recordId }], moreProblems: 1 }],
      });

      const dismissed = yield* call("problems-fix", {
        ...fix,
        ...mcpChange(),
        problem: seed.recordId,
      });

      assert(dismissed.isError);
      assert.contains(JSON.stringify(dismissed.content), "ProblemConflict");

      assert.match((yield* call("problems-list", { project: projectId })).structuredContent, {
        problems: [
          { status: "dismissed" },
          { status: "fixed", closing: { note: "Rewrote the guide" } },
        ],
        more: 0,
      });
      assert.match(
        (yield* call("problems-list", { project: projectId, limit: 1 })).structuredContent,
        {
          problems: [{ problemId: seed.recordId }],
          more: 1,
        },
      );

      yield* call("problems-report", { ...mcpChange(), problem: guide.recordId });
      assert.match((yield* located).structuredContent, {
        matches: [{ problems: [{ status: "open", reports: 2 }, {}], moreProblems: 0 }],
      });

      const unsolved = yield* call("problems-report", {
        ...mcpChange(),
        title: "The lint is slow",
      });

      assert(!unsolved.isError);
      const { structuredContent } = yield* call("problems-list", { project: projectId });
      assert.contains(JSON.stringify(structuredContent), '"workaround":null');

      yield* Effect.forEach(["A", "B", "C", "D"], (title) =>
        client("ReportProblem", { ...change(), title, workaround: "Run it twice" }),
      );
      const stillOpen = { status: "open" };
      assert.match((yield* located).structuredContent, {
        matches: [
          { problems: [stillOpen, stillOpen, stillOpen, stillOpen, stillOpen], moreProblems: 2 },
        ],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
