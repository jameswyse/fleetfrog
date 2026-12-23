import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { orchard, snapshot, testSessionHub } from "../sessions/testSessions.ts";
import { ProjectProblems } from "./ProjectProblems.ts";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectProblem } from "@fleetfrog/protocol/projects";

const problem = (title: string, changes: Partial<ProjectProblem> = {}): ProjectProblem => ({
  problemId: crypto.randomUUID(),
  title,
  workaround: "Run it twice",
  cost: null,
  status: "open",
  cameBack: false,
  reports: 1,
  reportedAt: "2026-09-01T00:00:00.000Z",
  reportedBy: null,
  source: null,
  closing: null,
  ...changes,
});

const open = Effect.fnUntraced(function* (
  problems: ReadonlyArray<ProjectProblem>,
  clients: ReadonlyArray<ClientGrant> = [],
) {
  const hub = yield* testSessionHub;
  hub.problems.push(...problems);
  hub.grants.push(...clients);

  const play = yield* HtmlPlay.make(ProjectProblems, {
    owner: "tester",
    projectId: orchard,
    machines: snapshot.machines,
  }).pipe(Effect.provide(yield* Layer.build(hub.layer)));

  yield* TestHost.settle;

  return { hub, play };
});

const changes = (requests: ReadonlyArray<{ readonly tag: string; readonly payload: unknown }>) =>
  requests.filter(({ tag }) => tag !== "ListGrants");

const button = (name: string) => HtmlLocator.role("button", { name });
const rows = HtmlLocator.role("listitem");
const list = HtmlLocator.role("list");
const heading = HtmlLocator.role("heading", { name: "Problems" });

test(
  "a problem marked as fixed keeps its place and offers undo, and moves to the closed ones later",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = problem("The seed script fails", { reports: 3, cameBack: true });
      const guide = problem("The guide is out of date");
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

      yield* play.click(button("Show closed"));
      yield* play.expect(button("Hide closed")).toBeFocused();
      assert(play.root.query(button("Reopen: The seed script fails")));
      yield* play.click(button("Hide closed"));
      assert.equal(play.root.all(rows).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem reopened from the closed ones keeps its place until they're hidden",
  testEffect(() =>
    Effect.gen(function* () {
      const closing = {
        recordId: crypto.randomUUID(),
        note: null,
        closedAt: "2026-09-02T00:00:00.000Z",
        closedBy: null,
      };

      const { play } = yield* open([
        problem("The seed script fails", { status: "fixed", reports: 3, closing }),
        problem("The guide is out of date"),
      ]);

      yield* play.click(button("Show closed"));
      yield* play.expect(list).toHaveText(/guide.*seed script/su);
      yield* play.click(button("Reopen: The seed script fails"));
      yield* TestHost.settle;
      assert(play.root.query(button("Mark fixed: The seed script fails")));
      yield* play.expect(list).toHaveText(/guide.*seed script/su);
      yield* play.click(button("Hide closed"));
      yield* play.expect(list).toHaveText(/seed script.*guide/su);
      yield* play.expect(heading).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting the only problem says so and leaves focus on the heading",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([problem("The seed script fails")]);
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
  "a deletion that fails keeps the problem, says why and leaves focus on the heading",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([problem("The seed script fails")]);
      yield* hub.interruptOnly("DeleteRecord");
      yield* play.click(button("Delete The seed script fails"));
      yield* play.click(button("Delete problem"));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 1);
      yield* play.expect(heading).toBeFocused();
      yield* play.expect(HtmlLocator.role("status")).toHaveText(/Could not save/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused change puts the problem back and says why",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([problem("The seed script fails")]);
      yield* hub.interruptOnly("CloseProblem");
      yield* play.click(button("Mark fixed: The seed script fails"));
      yield* TestHost.settle;
      assert(play.root.query(button("Mark fixed: The seed script fails")));
      yield* play.expect(HtmlLocator.role("status")).toHaveText(/Could not save/u);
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
      };

      const { hub, play } = yield* open(
        [
          problem("The seed script fails", { reportedBy: named }),
          problem("The guide is out of date", { reportedBy: gone }),
        ],
        [workshop],
      );

      assert.equal(play.root.all(rows).length, 2);
      yield* play.expect(list).toHaveText(/seed script.*Workshop.*guide.*Client 9f2e4d31/su);

      hub.grants.splice(0, 1, { ...workshop, revision: 2, label: "Greenhouse" });
      yield* TestClock.adjust("30 seconds");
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
  "the first problem can be added, and needs a workaround",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([]);
      const workaround = HtmlLocator.role("textbox", { name: "Workaround" });
      yield* play.click(button("Add problem"));
      yield* play.type(HtmlLocator.role("textbox", { name: "What goes wrong" }), "The seed fails");
      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), button("Add problem")));
      yield* play.expect(workaround).toBeFocused();
      assert.deepEqual(changes(hub.requests), []);
      yield* play.type(workaround, "Start the database first");
      yield* play.keydown(workaround, "Enter", { ctrl: true });
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        { payload: { title: "The seed fails", workaround: "Start the database first" } },
      ]);
      yield* play.expect(rows).toHaveText(/The seed fails.*You/su);
      yield* play.expect(button("Add problem")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem changed meanwhile isn't overwritten until you've seen it",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = problem("The seed script fails");
      const { hub, play } = yield* open([seed]);
      const workaround = HtmlLocator.role("textbox", { name: "Workaround" });
      yield* play.click(button("Edit The seed script fails"));
      yield* play.type(
        HtmlLocator.role("textbox", { name: "What goes wrong" }),
        "The seed script needs a database",
      );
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
  "a problem you add stays below the five reported most, whatever you edit next",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open(
        Array.from({ length: 6 }, (_, index) => problem(`Known problem ${index}`, { reports: 2 })),
      );

      assert.equal(play.root.all(rows).length, 5);
      yield* play.click(button("Add problem"));
      yield* play.type(HtmlLocator.role("textbox", { name: "What goes wrong" }), "The seed fails");
      yield* play.type(HtmlLocator.role("textbox", { name: "Workaround" }), "Run it twice");
      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), button("Add problem")));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 6);
      yield* play.expect(list).toHaveText(/Known problem 4.*The seed fails/su);
      yield* play.click(button("Show all"));
      assert.equal(play.root.all(rows).length, 7);
      yield* play.click(button("Show fewer"));

      for (const title of ["The seed fails", "Known problem 0"]) {
        yield* play.click(button(`Edit ${title}`));
        yield* play.type(HtmlLocator.role("textbox", { name: "Workaround" }), "Start it first");
        yield* play.click(button("Save"));
        yield* TestHost.settle;
        yield* play.expect(button(`Edit ${title}`)).toBeFocused();
        yield* play.expect(list).toHaveText(/The seed fails/u);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
