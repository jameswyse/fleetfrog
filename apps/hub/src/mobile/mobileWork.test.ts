import { randomUUID } from "node:crypto";

import { DateTime, Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { laptop, testCheckout, testFleet, testMachine } from "@fleetfrog/protocol/domain/testFleet";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { pullRequestPage } from "../github/pullRequestPage.ts";
import { wrappedForDeepSeek, wrappedForGrok } from "../history/apps/testT3Prompts.ts";
import { conversationPrompt } from "../history/sessionSummary.ts";
import { setup } from "../history/testHistory.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { problemPage } from "./mobileProblems.ts";
import { repositoryLabel } from "./mobileProjects.ts";
import { mobileOffset, mobileZone, partialPullRequests } from "./mobileWork.ts";

test("the mobile reader finds the request before shortening a long prompt", () => {
  const request = "Drain the pond";
  const ide = "# Context from my IDE setup:\n" + "pond.ts\n".repeat(1500);

  for (const prompt of [
    ide + "## My request for Codex:\n" + request,
    wrappedForDeepSeek(request),
    wrappedForGrok(request),
  ]) {
    assert.equal(conversationPrompt(prompt).trim(), request);
  }
});

test("the mobile reader keeps tagged text in the user's message", () => {
  const body = "Explain this:\n<error_log>\nConnection closed\n</error_log>";
  assert.equal(conversationPrompt(body), body);
});

test("the mobile reader shows the command and arguments a person typed", () => {
  const body =
    "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the import</command-args>";

  assert.equal(conversationPrompt(body), "/review the import");
});

test("mobile usage accepts fixed offsets from phone settings", () => {
  for (const name of ["GMT+05:30", "GMT-0330", "Australia/Brisbane"]) {
    assert.equal(Schema.is(mobileZone)(name), true);
  }

  for (const name of ["Unknown", "GMT+24:00", "GMT-03:75"]) {
    assert.equal(Schema.is(mobileZone)(name), false);
  }
});

test("PostgreSQL uses the opposite offset sign to the phone", () => {
  const east = mobileOffset("GMT+05:30");
  const west = mobileOffset("GMT-0330");
  assert(east && west);
  assert.equal(east.postgres, "UTC-05:30");
  assert.equal(west.postgres, "UTC+03:30");
  const time = DateTime.makeUnsafe("2026-12-30T23:15:00Z");
  assert.equal(DateTime.formatIsoDate(DateTime.setZone(time, east.zone)), "2026-12-31");
  assert.equal(DateTime.formatIsoDate(DateTime.setZone(time, west.zone)), "2026-12-30");
});

test("clearing a project repository title restores its label", () => {
  const key = "remote:github.com/orchard/pump";
  assert.equal(repositoryLabel(key, "", "pump"), "pump");
  assert.equal(repositoryLabel(key, "Controls", "pump"), "Controls");
  assert.equal(repositoryLabel(key, "", undefined), key);
});

test("a project without repositories has a complete count even without GitHub", () => {
  const fleet = buildFleet(testFleet());

  const page = pullRequestPage(
    fleet,
    { filter: "all", page: 0, machine: null, query: "", repositories: [] },
    null,
    null,
    {
      repositories: new Map(),
      checkedAt: null,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    DateTime.makeUnsafe("2026-01-02T00:00:00Z"),
    { demo: false, watched: true },
  );

  assert.equal(page.total, 0);
  assert.equal(partialPullRequests(page, [], fleet, []), false);
  assert.equal(partialPullRequests(page, null, fleet, []), true);
});

test("an archived GitHub repository leaves a project count incomplete unless its owner is ignored", () => {
  const archived = testCheckout("/maps", {
    _tag: "Remote",
    host: "github.com",
    path: "coast/maps",
  });

  const active = testCheckout("/pump", {
    _tag: "Remote",
    host: "github.com",
    path: "orchard/pump",
  });

  const fleet = buildFleet(
    testFleet([
      testMachine(laptop),
      [
        active,
        {
          ...archived,
          placement: { _tag: "Archive", originalPath: null, archivedAt: null },
        },
      ],
    ]),
  );

  const selected = [...fleet.repositories, ...fleet.archive].map(({ key }) => key);

  const page = pullRequestPage(
    fleet,
    { filter: "all", machine: null, page: 0, query: "", repositories: selected },
    null,
    null,
    {
      repositories: new Map(),
      checkedAt: null,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    DateTime.makeUnsafe("2026-01-02T00:00:00Z"),
    { demo: true, watched: true },
  );

  assert.equal(selected.length, 2);
  assert.equal(fleet.archive.length, 1);
  assert.equal(partialPullRequests(page, selected, fleet, []), true);
  assert.equal(partialPullRequests(page, selected, fleet, ["coast"]), false);
});

test(
  "a merge keeps both workarounds and the combined report count on the kept problem",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, sql, database, projectStore } = yield* setup;
      const [row] = yield* sql`select owner from projects where project_id=${project}`;
      const owner = yield* Schema.decodeUnknownEffect(UserId)(row?.owner);

      const kept = yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        title: "No database",
        workaround: "Reboot.",
      });

      const duplicate = yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        title: "Database offline",
        description: "**Offline**",
        workaround: "Run `start`",
      });

      yield* editor.client("MergeProblems", {
        projectId: project,
        problem: duplicate.recordId,
        into: kept.recordId,
      });

      const read = (status: "open" | "workarounds") =>
        problemPage(project, status, 0).pipe(
          Effect.provideService(CurrentCaller, {
            _tag: "Owner",
            owner,
            role: "admin",
            history: Effect.succeed("all" as const),
            projects: Effect.succeed("all" as const),
            write: Effect.void,
          }),
          Effect.provideService(ProjectStore, projectStore),
          Effect.provide(database),
        );

      const open = yield* read("open");
      const fixes = yield* read("workarounds");
      assert.equal(open.workarounds, 2);
      assert.deepEqual(
        fixes.rows.find(({ id }) => id === kept.recordId),
        open.rows[0],
      );
      assert.match(fixes, {
        total: 2,
        rows: [
          { id: kept.recordId, reports: 2 },
          {
            id: duplicate.recordId,
            reports: 1,
            workaround: "Run `start`",
            descriptionBlocks: [
              { kind: "paragraph", spans: [{ text: "Offline", style: "strong" }] },
            ],
            workaroundBlocks: [
              { kind: "paragraph", spans: [{ text: "Run " }, { text: "start", style: "code" }] },
            ],
          },
        ],
      });
    }),
  ),
);
