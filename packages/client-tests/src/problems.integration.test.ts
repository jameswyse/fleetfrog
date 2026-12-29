import { NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { RecordReceipt } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connectToHub } from "./testCli.ts";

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
            cliProcess(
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
      const description = "The first connection is refused before Postgres is ready.";

      const again = () =>
        call("problems-report", { ...mcpChange(), problem: seed.recordId, description });

      const reportTool = tools.find((tool) => tool.name === "problems-report");
      assert.match(reportTool?.inputSchema.properties, {
        title: { description: /80 characters/u },
        description: { description: /when it happens/u },
        workaround: { description: /step that worked/u },
      });
      const tooLong = yield* call("problems-report", { ...mcpChange(), title: "x".repeat(81) });
      assert(tooLong.isError);
      assert.contains(JSON.stringify(tooLong.content), "Move the details to the description.");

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
                description,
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
          { status: "dismissed", description },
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

      assert.match(
        (yield* call("problems-list", { status: "fixed", search: "GUIDE", sort: "latest" }))
          .structuredContent,
        { problems: [{ problemId: guide.recordId, projectId, status: "fixed" }], more: 0 },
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

      const duplicate = yield* report("The guide needs rewriting");
      const pair = { problem: duplicate.recordId, into: guide.recordId };
      assert.match(
        (yield* call("problems-merge", { project: projectId, ...pair })).structuredContent,
        pair,
      );
      yield* dashboard("SeparateProblem", { projectId, ...pair });
      yield* spawner.string(
        cliProcess(["problems", "merge", pair.problem, pair.into, "--project", projectId], { env }),
      );
      yield* call("problems-report", { ...mcpChange(), problem: pair.problem });
      assert.match(
        (yield* call("problems-list", { project: projectId, limit: 1 })).structuredContent,
        {
          problems: [{ problemId: pair.into, reports: 4, merged: [{ problemId: pair.problem }] }],
        },
      );
      yield* spawner.string(
        cliProcess(["problems", "fix", pair.problem, "--note", "Updated the guide"], { env }),
      );

      const fixed = (yield* dashboard("ReadProblems", { projectId })).find(
        (row) => row.problemId === pair.into,
      );

      assert.equal(fixed?.status, "fixed");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "problems lists the open ones in every project the person can read, wherever they run it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant } = yield* installation;
      const owner = yield* signIn("owner");
      const { env, client } = yield* grant(owner, "edit");

      const create = Effect.fnUntraced(function* (name: string) {
        const projectId = crypto.randomUUID();
        yield* client("Create", { projectId, commandId: crypto.randomUUID(), name });

        return projectId;
      });

      const report = Effect.fnUntraced(function* (projectId: string, title: string) {
        const { recordId } = yield* client("ReportProblem", {
          projectId,
          commandId: crypto.randomUUID(),
          title,
        });

        return recordId;
      });

      const orchard = yield* create("Orchard");
      const pond = yield* create("Pond");
      const seed = yield* report(orchard, "The seed script fails");
      yield* report(pond, "The pump test is flaky");
      const guide = yield* report(pond, "The guide is out of date");
      yield* client("ReportProblem", {
        projectId: orchard,
        commandId: crypto.randomUUID(),
        problem: seed,
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = Effect.fnUntraced(function* (
        args: readonly string[],
        signedIn: Record<string, string> = env,
      ) {
        const output = yield* spawner.string(cliProcess(args, { env: signedIn, cwd: "/" }));

        return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject))(output);
      });

      const fixed = yield* run(["problems", "fix", "the guide is out of date", "--note", "Done"]);
      assert.match(fixed, { status: "Recorded" });
      assert.match(yield* run(["problems", "fix", seed, "--note", "Done"]), {
        status: "Recorded",
      });
      yield* client("ReportProblem", {
        projectId: orchard,
        commandId: crypto.randomUUID(),
        problem: seed,
      });

      const posted = yield* run(["problems", "update", seed, "Check #41", "--project", orchard]);
      const { recordId: updateId } = yield* Schema.decodeUnknownEffect(RecordReceipt)(posted);
      const options = ["--project", orchard, "--version"];
      yield* run(["problems", "edit-update", updateId, "Check #42", ...options, "1"]);
      assert.match(yield* run(["problems", orchard, "--problem", seed]), {
        problems: [{ problemId: seed, reports: 3, updates: [{ text: "Check #42", version: 2 }] }],
      });
      yield* run(["problems", "delete-update", updateId, ...options, "2"]);
      assert.match(yield* run(["problems", orchard, "--problem", seed]), {
        problems: [{ problemId: seed, reports: 3, updates: [] }],
      });

      assert.match(yield* run(["problems", "--problem", guide]), {
        problems: [{ projectId: pond, problemId: guide, status: "fixed" }],
      });
      const everywhere = yield* run(["problems"]);
      assert.match(everywhere, {
        problems: [
          { projectId: orchard, projectName: "Orchard", title: "The seed script fails" },
          { projectId: pond, projectName: "Pond", title: "The pump test is flaky" },
        ],
        more: 0,
      });
      assert.notContains(JSON.stringify(everywhere), guide);
      assert.match(yield* run(["problems", "list", "--limit", "1"]), {
        problems: [{ projectId: orchard }],
        more: 1,
      });

      assert.match(yield* run(["problems", "--status", "fixed", "--search", "GUIDE"]), {
        problems: [{ projectId: pond, problemId: guide }],
        more: 0,
      });
      assert.match(yield* run(["problems", "--sort", "least", "--limit", "1"]), {
        problems: [{ projectId: pond, status: "open" }],
        more: 1,
      });

      const limited = yield* grant(owner, "read", [pond]);
      const permitted = yield* run(["problems"], limited.env);
      assert.match(permitted, { problems: [{ projectId: pond }], more: 0 });
      assert.notContains(JSON.stringify(permitted), "seed");

      assert.match(yield* run(["problems", "Pond"]), {
        problems: [{ title: "The pump test is flaky" }, { problemId: guide, status: "fixed" }],
        more: 0,
      });

      const again = yield* spawner.string(
        cliProcess(["problems", "fix", guide, "--project", "Pond", "--note", "Done"], { env }),
        { includeStderr: true },
      );

      assert.contains(again, "That problem is already marked as fixed.");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "projects-find previews descriptions at a word boundary while problems-list keeps merged details in full",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant } = yield* installation;
      const { env, client } = yield* grant(yield* signIn("owner"), "edit");
      const projectId = crypto.randomUUID();
      const change = () => ({ projectId, commandId: crypto.randomUUID() });

      yield* client("Create", { ...change(), name: "Orchard" });
      yield* client("Link", {
        ...change(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const start = "Slow response. ".repeat(13).trimEnd();
      const description = start + " Connection timed out.";

      const { recordId: into } = yield* client("ReportProblem", {
        ...change(),
        title: "Requests time out",
        description,
      });

      const { recordId: problem } = yield* client("ReportProblem", {
        ...change(),
        title: "Timeout",
        description,
      });

      yield* client("MergeProblems", { projectId, problem, into });
      const mcp = yield* connectToHub(env);
      const tools = yield* mcp.listTools();

      const call = Effect.fnUntraced(function* (name: string, input: Schema.JsonObject) {
        const tool = tools.find((listed) => listed.name === name);
        assert(tool);

        return (yield* mcp.callTool({ tool, arguments: input })).structuredContent;
      });

      const details = (text: string) => ({
        problems: [{ description: text, merged: [{ description: text }] }],
      });

      assert.match(yield* call("projects-find", { remote: "example.test/orchard" }), {
        matches: [details(start + "…")],
      });
      assert.match(yield* call("problems-list", { project: projectId }), details(description));
      assert.match(yield* call("projects-show", { project: projectId }), details(description));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
