import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { McpProtocol } from "effect/ai";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connect, reply } from "../client/testMcpClient.ts";
import { common, header, line } from "../history/testHistory.ts";
import { librarySetup, newest } from "./testLibrary.ts";

test(
  "the sign-in machine follows each save, with the app from that MCP request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, reader, save, project, machineId, sql } = yield* librarySetup;
      yield* sql`update project_grants set cli_machine=${machineId} where id=${editor.id}`;
      const { item } = yield* save({ "plan.md": "Check the drawing" });
      const list = { sort: newest, machines: [machineId] } as const;
      const origin = { app: "FleetFrog CLI", machine: machineId };
      assert.match(yield* dashboard("LibraryItems", list), {
        items: [{ item, source: null, reportedOrigin: origin }],
      });
      assert.match(yield* dashboard("LibraryItem", { item }), {
        versions: [{ reportedOrigin: origin }],
      });
      assert.match(yield* dashboard("LibraryCounts", {}), [{ machine: machineId, items: 1 }]);
      assert.deepEqual((yield* editor.client("LibraryItems", list)).items, []);
      assert.match(yield* reader.client("LibraryItems", list), {
        items: [{ savedByLabel: null, reportedOrigin: origin }],
      });

      for (const kind of ["decision", "result"] as const) {
        yield* editor.client("Record", {
          projectId: project,
          commandId: randomUUID(),
          kind,
          title: "Keep the lid",
        });
      }

      assert.match(yield* dashboard("ReadRecords", { projectId: project }), [
        { reportedOrigin: origin },
        { reportedOrigin: origin },
      ]);

      for (const [protocol, name, app] of [
        [McpProtocol.v2025_11_25, "Draft\u202e\nEditor", "DraftEditor"],
        [McpProtocol.v2026_07_28, "A".repeat(110), "A".repeat(100)],
      ] as const) {
        const { call } = yield* connect(editor.env, protocol, name);
        assert.match(
          reply(
            yield* call("problems-report", {
              project,
              commandId: randomUUID(),
              title: "No printer " + app.slice(0, 5),
            }),
          ),
          { status: "Recorded" },
        );
        assert.match(
          (yield* dashboard("ReadProblems", { projectId: project })).find(
            (problem) => problem.title === "No printer " + app.slice(0, 5),
          ),
          {
            reportedOrigin: { app, machine: machineId },
          },
        );
      }

      yield* editor.client("ArchiveLibraryItem", { item });
      assert.match(yield* dashboard("LibraryItem", { item }), {
        archived: { reportedOrigin: origin },
      });
      yield* dashboard("UnarchiveLibraryItem", { item });
      yield* sql`update project_grants set cli_machine=null where id=${editor.id}`;
      assert.match(yield* dashboard("LibraryItems", list), { items: [{ reportedOrigin: origin }] });
    }),
  ),
);

test(
  "a fix has its own client and links to the session that closed the problem",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, project, machineId, history, key, position, sql } =
        yield* librarySetup;

      const { recordId: problem } = yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        title: "Missing drawing",
      });

      yield* sql`update project_grants set cli_machine=${machineId} where id=${editor.id}`;

      const fix = yield* editor.client("CloseProblem", {
        projectId: project,
        commandId: randomUUID(),
        problem,
        as: "fixed",
      });

      const read = dashboard("ReadProblems", { projectId: project });
      assert.match(yield* read, [
        { closing: { reportedOrigin: { app: "FleetFrog CLI", machine: machineId } } },
      ]);

      const pieces = [
        header,
        line({ ...common, kind: "result", call: "one", body: JSON.stringify(fix) }),
      ];

      yield* history.append(machineId, { ...key, position, target: 2, pieces });
      assert.match(yield* read, [
        { source: null, closing: { source: { session: key.session, from: 1 } } },
      ]);
    }),
  ),
);
