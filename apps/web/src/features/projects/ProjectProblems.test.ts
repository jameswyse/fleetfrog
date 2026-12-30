import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { besideToasts } from "#/ui/testToasts.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  orchard,
  pumpSession,
  lidSession,
  snapshot,
  testSessionHub,
} from "../sessions/testSessions.ts";
import { ProjectProblems } from "./ProjectProblems.ts";
import { testProblem } from "./testProjects.ts";
import { openProjectTab } from "./testProjectTab.ts";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectProblem } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "./projectSelection.ts";

const open = Effect.fnUntraced(function* (
  problems: ReadonlyArray<ProjectProblem>,
  clients: ReadonlyArray<ClientGrant> = [],
  search: ProjectRoute["search"] = {},
) {
  const hub = yield* testSessionHub;
  hub.problems.push(...problems);
  hub.grants.push(...clients);

  const { play, history } = yield* openProjectTab(
    hub.layer,
    { tab: "problems", ...search },
    (h, route) =>
      besideToasts(
        h,
        ProjectProblems(h, {
          props: { owner: "tester", projectId: orchard, machines: snapshot.machines, route },
        }),
      ),
  );

  return { hub, play, history };
});

const changes = (requests: ReadonlyArray<{ readonly tag: string; readonly payload: unknown }>) =>
  requests.filter(({ tag }) => tag !== "ListGrants");

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const titleField = HtmlLocator.role("textbox", { name: "Title" });
const description = HtmlLocator.role("textbox", { name: "Description (optional)" });
const workaround = HtmlLocator.role("textbox", { name: "Workaround (optional)" });
const rows = HtmlLocator.role("listitem");
const list = HtmlLocator.role("list");
const chosen = Locator.and(rows, Locator.attr("aria-current", "true"));
const heading = HtmlLocator.role("heading", { name: "Problems" });

test(
  "a problem marked as fixed keeps its place and offers undo, and moves to its own list later",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = testProblem("The seed script fails", { reports: 3, cameBack: true });
      const guide = testProblem("The guide is out of date");
      const { hub, play } = yield* open([seed, guide]);

      yield* play.click(button("Mark fixed: The seed script fails"));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 2);
      yield* play.expect(list).toHaveText(/Came back after a fix/u);
      yield* play.click(button("Undo: The seed script fails"));
      yield* TestHost.settle;
      yield* play.click(button("Not worth fixing: The seed script fails"));
      yield* TestHost.settle;

      assert.match(changes(hub.requests), [
        { tag: "CloseProblem", payload: { problem: seed.problemId, as: "fixed" } },
        { tag: "DeleteRecord" },
        { tag: "CloseProblem", payload: { problem: seed.problemId, as: "dismissed" } },
      ]);

      yield* play.click(button(/^Not worth fixing\s*1$/u));
      yield* TestHost.settle;
      assert(play.root.query(button("Reopen: The seed script fails")));
      assert.equal(play.root.all(rows).length, 1);
      yield* play.click(button(/^Open\s*1$/u));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/The guide is out of date/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem reopened among the fixed ones keeps its place until another list is shown",
  testEffect(() =>
    Effect.gen(function* () {
      const closing = {
        recordId: crypto.randomUUID(),
        note: null,
        closedAt: "2026-09-02T00:00:00.000Z",
        closedBy: null,
      };

      const { play } = yield* open([
        testProblem("The seed script fails", { status: "fixed", reports: 3, closing }),
        testProblem("The guide is out of date"),
      ]);

      yield* play.click(button(/^Fixed\s*1$/u));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/seed script/u);
      yield* play.click(button("Reopen: The seed script fails"));
      yield* TestHost.settle;
      assert(play.root.query(button("Mark fixed: The seed script fails")));
      yield* play.click(button(/^Open\s*2$/u));
      yield* TestHost.settle;
      yield* play.expect(list).toHaveText(/seed script.*guide/su);
      yield* play.click(button(/^Fixed\s*0$/u));
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("No fixed problems.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem reopened from a link to it is among the open ones as soon as they are shown",
  testEffect(() =>
    Effect.gen(function* () {
      const closing = {
        recordId: crypto.randomUUID(),
        note: null,
        closedAt: "2026-09-02T00:00:00.000Z",
        closedBy: null,
      };

      const seed = testProblem("The seed script fails", { status: "fixed", closing });
      const { play } = yield* open([seed], [], { problem: seed.problemId });

      yield* play.click(button("Reopen: The seed script fails"));
      yield* TestHost.settle;
      yield* play.click(button(/^Open\s*1$/u));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/The seed script fails/u);
      assert.equal(play.root.all(rows).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting the only problem says so and leaves focus on the heading",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([testProblem("The seed script fails")]);
      yield* play.click(button("Delete The seed script fails"));
      yield* play.click(button("Delete problem"));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 0);
      yield* play.expect(heading).toBeFocused();
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Problem deleted.");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a problem needs a fresh confirmation after its text or merged problems change",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = testProblem("Seed fails");
      const renamed = { ...seed, title: "Seed timed out" };
      const edited = { ...renamed, workaround: "Wait for the database" };
      const { hub, play } = yield* open([seed]);
      const confirm = button("Delete problem");
      const refresh = TestClock.adjust("30 seconds").pipe(Effect.andThen(TestHost.settle));

      yield* play.click(button("Delete Seed fails"));
      hub.problems.push(testProblem("Another problem"));
      hub.problems[0] = { ...seed, reports: 2 };
      yield* refresh;
      yield* play.expect(confirm).toExist();

      for (const revised of [
        renamed,
        edited,
        { ...edited, merged: [testProblem("Startup failed")] },
      ]) {
        hub.problems[0] = revised;
        yield* refresh;
        yield* play.expect(confirm).toBeAbsent();
        yield* play.expect(heading).toBeFocused();
        yield* play.click(button("Delete " + revised.title));
      }

      yield* play.expect(HtmlLocator.role("dialog")).toHaveText(/Startup failed/u);
      hub.problems.shift();
      yield* refresh;
      yield* play.expect(confirm).toBeAbsent();
      yield* play.expect(heading).toBeFocused();
      assert.deepEqual(changes(hub.requests), []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a deletion that fails keeps the problem, says why and leaves focus on the heading",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([testProblem("The seed script fails")]);
      yield* hub.interruptOnly("DeleteRecord");
      yield* play.click(button("Delete The seed script fails"));
      yield* play.click(button("Delete problem"));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 1);
      yield* play.expect(heading).toBeFocused();
      yield* play.expect(Locator.text("Could not save")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused change puts the problem back and says why",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([testProblem("The seed script fails")]);
      yield* hub.interruptOnly("CloseProblem");
      yield* play.click(button("Mark fixed: The seed script fails"));
      yield* TestHost.settle;
      assert(play.root.query(button("Mark fixed: The seed script fails")));
      yield* play.expect(Locator.text("Could not save")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem names the client that reported it as Settings does, or by its ID once it's gone",
  testEffect(() =>
    Effect.gen(function* () {
      const [named, gone] = [
        "5b0c1a7e-7d0e-4c0e-9d57-3f3c2f8a1b11",
        "9f2e4d31-0b8b-4f55-8a43-6c1d7e9a2c22",
      ];

      const workshop: ClientGrant = {
        id: named,
        revision: 1,
        label: "Workshop",
        access: "edit",
        projects: "all",
        historyRead: false,
        signedIn: null,
        lastUsedAt: null,
      };

      const { hub, play } = yield* open(
        [
          testProblem("The seed script fails", { reportedBy: named }),
          testProblem("The guide is out of date", { reportedBy: gone }),
        ],
        [workshop],
      );

      assert.equal(play.root.all(rows).length, 2);
      yield* play.expect(list).toHaveText(/seed script.*Workshop.*guide.*Client 9f2e4d31/su);

      hub.grants.splice(0, 1, { ...workshop, revision: 2, label: "Greenhouse" });
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(list).toHaveText(/seed script.*Greenhouse/su);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without problems says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([]);
      assert(play.root.query(heading));
      assert(play.root.query(Locator.text("No open problems.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the first problem can be added without a workaround, but has to say what goes wrong",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([]);
      const save = Locator.inside(HtmlLocator.role("dialog"), button("Add problem"));
      yield* play.click(button("Add problem"));
      yield* play.click(save);
      yield* play.expect(titleField).toBeFocused();
      assert.deepEqual(changes(hub.requests), []);
      yield* play.type(titleField, "x".repeat(81));
      yield* play.click(save);
      yield* play.expect(titleField).toHaveValue("x".repeat(81));
      yield* play
        .expect(HtmlLocator.role("dialog"))
        .toHaveText(/Move the details to the description/u);
      yield* play.type(titleField, "The seed fails");
      yield* play.type(description, "The first run stops before creating any users.");
      yield* play.click(save);
      yield* TestHost.settle;
      yield* play
        .expect(rows)
        .toHaveText(/The seed fails.*The first run stops before creating any users.*You/su);
      yield* play.expect(Locator.text("Workaround:")).toBeAbsent();
      yield* play.expect(button("Add problem")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem changed meanwhile isn't overwritten until you've seen it",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = testProblem("The seed script fails");
      const { hub, play } = yield* open([seed]);
      yield* play.click(button("Edit The seed script fails"));
      yield* play.type(titleField, "The seed script needs a database");
      yield* play.type(workaround, "Start the database first");
      hub.problems.splice(0, 1, { ...seed, workaround: "Wait a minute" });
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.deepEqual(changes(hub.requests), []);
      yield* play.expect(workaround).toHaveValue("Start the database first");
      yield* play.expect(HtmlLocator.role("dialog")).toHaveText(/Wait a minute/u);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        {
          payload: {
            problem: seed.problemId,
            title: "The seed script needs a database",
            workaround: "Start the database first",
          },
        },
      ]);
      yield* play.expect(list).toHaveText(/needs a database.*Start the database first/su);
      yield* play.expect(button("Edit The seed script needs a database")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to a fixed problem opens the list it is in",
  testEffect(() =>
    Effect.gen(function* () {
      const fixed = testProblem("The seed script fails", {
        status: "fixed",
        closing: {
          recordId: crypto.randomUUID(),
          note: null,
          closedAt: "2026-09-02T00:00:00.000Z",
          closedBy: null,
        },
      });

      const { play } = yield* open([testProblem("The guide is out of date"), fixed], [], {
        problem: fixed.problemId,
      });

      yield* play.expect(chosen).toHaveText(/The seed script fails/u);
      assert.equal(play.root.all(rows).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Back returns to the open problems",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* open([
        testProblem("The seed script fails", { status: "dismissed" }),
        testProblem("The guide is out of date"),
      ]);

      yield* play.click(button(/^Not worth fixing\s*1$/u));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/seed script/u);
      history.go(-1);
      yield* TestHost.settle;
      assert.equal(play.root.query(button(/^Reopen/u)), undefined);
      yield* play.expect(rows).toHaveText(/guide/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem fixed from its menu can be undone in place",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* open([testProblem("No seeds")]);
      yield* play.focus(button("Edit No seeds"));
      yield* play.press("ContextMenu");
      yield* play.click(HtmlLocator.role("menuitem", { name: "Mark fixed" }));
      yield* play.expect(button("Undo: No seeds")).toBeFocused();
      yield* play.press("ContextMenu");
      yield* play.click(HtmlLocator.role("menuitem", { name: "Undo" }));
      yield* play.expect(button("Mark fixed: No seeds")).toBeFocused();
      assert.deepEqual(
        changes(hub.requests).map(({ tag }) => tag),
        ["CloseProblem", "DeleteRecord"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Undo in an open menu cannot remove a newer resolution",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = testProblem("No seeds");
      const { play, hub } = yield* open([seed]);
      yield* play.click(button("Mark fixed: No seeds"));
      yield* play.expect(button("Undo: No seeds")).toBeFocused();
      yield* play.press("ContextMenu");
      const undo = HtmlLocator.role("menuitem", { name: "Undo" });
      yield* play.expect(undo).toExist();
      hub.problems.splice(0, 1, {
        ...seed,
        reports: seed.reports + 1,
        status: "fixed",
        closing: {
          recordId: crypto.randomUUID(),
          note: null,
          closedAt: "2026-09-04T00:00:00.000Z",
          closedBy: null,
        },
      });
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("2 reports")));
      yield* play.expect(undo).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a menu stays closed when the problem leaves and returns to the open list",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = testProblem("No seeds");
      const { play, hub } = yield* open([seed]);
      yield* play.focus(button("Edit No seeds"));
      yield* play.press("ContextMenu");
      const menu = HtmlLocator.role("menuitem", { name: "Mark fixed" });
      yield* play.expect(menu).toExist();
      hub.problems.splice(0, 1, {
        ...seed,
        status: "fixed",
        closing: {
          recordId: crypto.randomUUID(),
          note: null,
          closedAt: "2026-09-04T00:00:00.000Z",
          closedBy: null,
        },
      });
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(menu).toBeAbsent();
      hub.problems.splice(0, 1, seed);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      assert(play.root.query(button("Edit No seeds")));
      yield* play.expect(menu).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "merging names the problem to keep and an old session link selects the combined problem",
  testEffect(() =>
    Effect.gen(function* () {
      const duplicate = testProblem("Seed timed out");
      const kept = testProblem("Seed needs a database");
      const { play, hub } = yield* open([duplicate, kept]);
      yield* play.click(button("Merge Seed timed out"));
      yield* play.click(HtmlLocator.role("radio", { name: /Seed needs a database/u }));
      yield* play.click(button("Merge problems"));
      yield* TestHost.settle;
      const pair = { projectId: orchard, problem: duplicate.problemId, into: kept.problemId };
      assert.match(changes(hub.requests), [{ tag: "MergeProblems", payload: pair }]);

      const merged = yield* open([{ ...kept, merged: [duplicate], reports: 2 }], [], {
        problem: duplicate.problemId,
      });

      yield* merged.play.expect(chosen).toHaveText(/Seed needs a database/u);
      yield* merged.play.click(button("Separate Seed timed out"));
      yield* TestHost.settle;
      yield* merged.play.expect(button("Mark fixed: Seed needs a database")).toBeFocused();
      assert.match(changes(merged.hub.requests), [{ tag: "SeparateProblem", payload: pair }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Last seen uses the newest merged report and each title keeps its session link",
  testEffect(() =>
    Effect.gen(function* () {
      const original = {
        session: pumpSession,
        title: "Run the seed",
        tool: "codex" as const,
        machine: "bench",
        from: 42,
        numbering: 1,
      };

      const latest = { ...original, session: lidSession, title: "Retry the seed", from: 57 };

      const kept = testProblem("Seed timed out", {
        source: original,
        reportedAt: "2026-01-01T00:00:00.000Z",
      });

      const duplicate = testProblem("Database still starting", {
        source: latest,
        reportedAt: "2026-02-01T00:00:00.000Z",
      });

      const { play } = yield* open([
        {
          ...kept,
          kept,
          merged: [duplicate],
          reports: 2,
          reportedAt: duplicate.reportedAt,
          source: latest,
        },
      ]);

      yield* play
        .expect(
          Locator.inside(Locator.text("Last seen"), Locator.attr("datetime", duplicate.reportedAt)),
        )
        .toExist();

      for (const { title, session, from } of [original, latest]) {
        const link = play.root.get(HtmlLocator.role("link", { name: title }));
        assert.contains(String(link.attrs?.href), session);
        assert.contains(String(link.attrs?.href), `at=${from}`);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "editing a description keeps an unchanged legacy title",
  testEffect(() =>
    Effect.gen(function* () {
      const title = "Legacy ".padEnd(240, "x");
      const { hub, play } = yield* open([testProblem(title)]);
      yield* play.click(button("Edit " + title));
      yield* play.expect(titleField).toHaveValue(title);
      yield* play.type(description, "The database is still starting.");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        { payload: { title, description: "The database is still starting." } },
      ]);
      yield* play.expect(rows).toHaveText(/The database is still starting/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "only your updates have controls and deleting a problem shows every update",
  testEffect(() =>
    Effect.gen(function* () {
      const update = {
        updateId: crypto.randomUUID(),
        version: 1,
        author: null,
        createdAt: "2026-09-01T00:00:00.000Z",
        source: null,
        text: "Check #41",
      };

      const other = {
        ...update,
        updateId: crypto.randomUUID(),
        author: crypto.randomUUID(),
        text: "Test on iOS",
      };

      const problem = testProblem("Seed fails", { updates: [update, other], updateCount: 2 });
      const { hub, play } = yield* open([problem]);
      yield* play.click(button("2 updates for Seed fails"));
      assert(play.root.query(button("Hide updates for Seed fails")));
      assert(!play.root.query(button("Edit update: Test on iOS")));
      assert(!play.root.query(button("Delete update: Test on iOS")));
      yield* play.click(button("Edit update: Check #41"));
      const field = HtmlLocator.role("textbox", { name: "Edit update" });
      yield* play.expect(field).toBeFocused();
      yield* play.type(field, "Check #42");
      yield* play.click(button("Save changes"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        {
          tag: "EditProblemUpdate",
          payload: { updateId: update.updateId, version: 1, text: "Check #42" },
        },
      ]);
      yield* play.click(button("Delete Seed fails"));
      yield* play.expect(HtmlLocator.role("dialog")).toHaveText(/Check #41.*Test on iOS/su);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the phone menu opens the problem editor and returns focus on cancel",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([testProblem("Seed fails"), testProblem("Another problem")]);
      const more = button("More actions for Seed fails");
      yield* play.click(more);
      assert(play.root.query(button("Merge into…")));
      yield* play.click(button("Edit"));
      yield* play.expect(titleField).toHaveValue("Seed fails");
      yield* play.click(button("Cancel"));
      yield* TestHost.settle;
      yield* play.expect(more).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a linked fix names its session's tool and an unlinked fix names its app",
  testEffect(() =>
    Effect.gen(function* () {
      const closing = {
        recordId: crypto.randomUUID(),
        note: null,
        closedAt: "2026-09-02T00:00:00.000Z",
        closedBy: crypto.randomUUID(),
        reportedOrigin: { app: "Executor", machine: null },
      };

      const source = {
        session: pumpSession,
        title: "Fix the seed",
        tool: "codex" as const,
        machine: "bench",
        from: 42,
        numbering: 1,
      };

      const { play } = yield* open([
        testProblem("Seed fails", { status: "fixed", closing: { ...closing, source } }),
        testProblem("Guide missing", {
          status: "fixed",
          closing: { ...closing, recordId: crypto.randomUUID() },
        }),
      ]);

      yield* play.click(button(/^Fixed\s*2$/u));
      yield* TestHost.settle;
      assert.match(
        Locator.textOf(play.root.get(list)),
        /Seed fails.*marked by Codex.*Guide missing.*marked by Executor/su,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repeat report names its own app and keeps a link to an earlier report",
  testEffect(() =>
    Effect.gen(function* () {
      const problem = testProblem("Seed fails", {
        reports: 2,
        cost: "Two retries",
        reportedBy: crypto.randomUUID(),
        reportedOrigin: { app: "Executor", machine: null },
        source: {
          session: pumpSession,
          title: "Run the seed",
          tool: "codex",
          machine: "bench",
          from: 42,
          numbering: 1,
          earlierReport: true,
        },
      });

      const { play } = yield* open([problem]);
      const text = Locator.textOf(play.root.get(list));
      assert.match(text, /Executor.*Earlier report.*Two retries/su);
      assert(!text.includes("Codex"));
      const link = play.root.get(HtmlLocator.role("link", { name: /Earlier report/u }));
      assert.contains(String(link.attrs?.href), pumpSession);
      assert.contains(String(link.attrs?.href), "at=42");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
