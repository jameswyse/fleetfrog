import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { orchard, snapshot, testSessionHub } from "../sessions/testSessions.ts";
import { ProjectProblems } from "./ProjectProblems.ts";

import type { ProjectProblem } from "@fleetfrog/protocol/projects";

const problem = (title: string, changes: Partial<ProjectProblem> = {}): ProjectProblem => ({
  problemId: crypto.randomUUID(),
  title,
  workaround: "Run it twice",
  cost: null,
  status: "open",
  reports: 1,
  reportedAt: "2026-09-01T00:00:00.000Z",
  reportedBy: null,
  source: null,
  closing: null,
  ...changes,
});

const open = Effect.fnUntraced(function* (problems: ReadonlyArray<ProjectProblem>) {
  const hub = yield* testSessionHub;
  hub.problems.push(...problems);

  const play = yield* HtmlPlay.make(ProjectProblems, {
    owner: "tester",
    projectId: orchard,
    machines: snapshot.machines,
  }).pipe(Effect.provide(yield* Layer.build(hub.layer)));

  yield* TestHost.settle;

  return { hub, play };
});

const button = (name: string) => HtmlLocator.role("button", { name });
const rows = HtmlLocator.role("listitem");

test(
  "a problem marked as fixed keeps its place and offers undo, and moves to the closed ones later",
  testEffect(() =>
    Effect.gen(function* () {
      const seed = problem("The seed script fails", { reports: 3 });
      const guide = problem("The guide is out of date");
      const { hub, play } = yield* open([seed, guide]);

      yield* play.click(button("Fixed: The seed script fails"));
      yield* TestHost.settle;
      assert.equal(play.root.all(rows).length, 2);
      yield* play.click(button("Undo: The seed script fails"));
      yield* TestHost.settle;
      yield* play.click(button("Not worth fixing: The seed script fails"));
      yield* TestHost.settle;

      assert.match(hub.requests, [
        { tag: "CloseProblem", payload: { problem: seed.problemId, as: "fixed" } },
        { tag: "DeleteRecord" },
        { tag: "CloseProblem", payload: { problem: seed.problemId, as: "dismissed" } },
      ]);

      yield* play.click(button("Show closed"));
      assert(play.root.query(button("Reopen: The seed script fails")));
      yield* play.click(button("Hide closed"));
      assert.equal(play.root.all(rows).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused change puts the problem back and says why",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([problem("The seed script fails")]);
      yield* hub.interruptOnly("CloseProblem");
      yield* play.click(button("Fixed: The seed script fails"));
      yield* TestHost.settle;
      assert(play.root.query(button("Fixed: The seed script fails")));
      yield* play.expect(HtmlLocator.role("status")).toHaveText(/Could not save/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without problems shows nothing",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([]);
      assert(!play.root.query(HtmlLocator.role("heading", { name: "Problems" })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
