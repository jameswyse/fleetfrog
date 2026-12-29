import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recording, title } from "./testSaves.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const outcomes = Effect.gen(function* () {
  const hub = yield* recording;

  const saves = (session: typeof SessionId.Type, client = hub.reader.client) =>
    Effect.andThen(hub.settle, client("Outline", { session })).pipe(
      Effect.map((outline) => outline.saves),
    );

  return { ...hub, saves };
});

test(
  "a session lists what it saved in order, each with the step that saved it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, shown, upload, record, saveVersion, saves, editor, project } = yield* outcomes;
      const decision = yield* record({ kind: "decision", title: "Print the lid in PETG" });

      const report = {
        projectId: project,
        title: "The slicer needs a spool",
        commandId: randomUUID(),
      };

      const problem = yield* editor.client("ReportProblem", report);

      const drawing = yield* saveVersion(
        { "lid.md": "One" },
        { _tag: "New", title: "Lid drawing", project },
      );

      const { item } = drawing;

      const redrawn = yield* saveVersion(
        { "lid.md": "Two" },
        { _tag: "Version", item, expectedVersion: 1 },
      );

      const session = yield* upload([
        start,
        shown(-4, decision),
        shown(-3, problem),
        shown(-2, drawing),
        shown(-1, redrawn),
      ]);

      const step = (from: number) => ({ session, from, numbering: 0 });

      assert.match(yield* saves(session), [
        {
          project,
          kind: "decision",
          record: decision.recordId,
          title: "Print the lid in PETG",
          confirmed: false,
          replaced: false,
          source: step(1),
        },
        {
          project,
          kind: "problem",
          problem: problem.recordId,
          title: "The slicer needs a spool",
          source: step(2),
        },
        {
          kind: "library",
          item,
          version: 2,
          title: "Lid drawing",
          versions: 2,
          replaced: false,
          source: step(4),
        },
      ]);
    }),
  ),
);

test(
  "a session lists only what it saved, not what it read or what another session may have saved",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, shown, upload, record, saves } = yield* outcomes;
      const receipt = yield* record();
      const quiet = yield* upload([start, called(0, "ls")]);
      const first = yield* upload([start, shown(-2, receipt)]);
      assert.match(yield* saves(first), [{ record: receipt.recordId }]);
      assert.deepEqual(yield* saves(quiet), []);

      const second = yield* upload([start, shown(-1, receipt)]);
      assert.deepEqual(yield* saves(first), []);
      assert.deepEqual(yield* saves(second), []);
    }),
  ),
);

test(
  "a subagent's saves appear in its parent only for someone who can open the subagent",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* outcomes;
      const { start, called, shown, upload, record, saves, dashboard, create, project } = hub;
      const otherProject = randomUUID();
      yield* create(otherProject, hub.editor.client, "remote:example.test/pond");
      const native = randomUUID();
      const receipt = yield* record();

      const child = yield* upload([start, shown(-2, receipt)], {
        parent: native,
        repository: "pond",
      });

      const parent = yield* upload([start, called(-3, "ls")], { native });
      assert.match(yield* saves(parent), [{ source: { session: child, from: 1 } }]);

      const change = {
        _tag: "Update",
        id: hub.reader.id,
        revision: 2,
        label: "Planner",
        projects: [project],
        historyRead: true,
      };

      assert.equal((yield* hub.rpc(hub.owner, change)).outcome, "Success");
      assert.deepEqual(yield* saves(parent), []);
      assert.match(yield* saves(parent, dashboard), [{ source: { session: child } }]);
    }),
  ),
);

test(
  "a subagent's save links to the step that made it, not to the call that asked for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, shown, upload, record, saves } = yield* outcomes;
      const receipt = yield* record();
      const native = randomUUID();
      const request = JSON.stringify({ task: `Record "${receipt.recordId}": ${title}` });
      const parent = yield* upload([start, called(-3, request, "delegate_task")], { native });
      assert.match(yield* saves(parent), [{ source: { session: parent, from: 1 } }]);

      const child = yield* upload([start, called(-2, "ls"), shown(-2, receipt)], {
        parent: native,
      });

      assert.match(yield* saves(parent), [{ source: { session: child, from: 2 } }]);
    }),
  ),
);

test(
  "a session opens the version it saved after another session saves a newer one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, shown, upload, saveVersion, saves } = yield* outcomes;
      const drawing = yield* saveVersion({ "lid.md": "One" });
      const { item } = drawing;
      const first = yield* upload([start, shown(-3, drawing)]);

      const redrawn = yield* saveVersion(
        { "lid.md": "Two" },
        { _tag: "Version", item, expectedVersion: 1 },
      );

      const second = yield* upload([start, shown(-2, redrawn)]);

      assert.match(yield* saves(first), [
        { item, version: 1, versions: 1, replaced: true, source: { session: first } },
      ]);
      assert.match(yield* saves(second), [{ item, version: 2, versions: 1, replaced: false }]);
    }),
  ),
);

test(
  "a session someone can open leaves out what it saved to a project they can't",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* outcomes;
      const { start, shown, upload, record, saveVersion, saves, dashboard, create, project } = hub;
      const hidden = randomUUID();
      yield* create(hidden, hub.editor.client, "remote:example.test/pond");

      const secret = yield* record({
        projectId: hidden,
        title: "The pond leaks at the north wall",
      });

      const plan = yield* saveVersion(
        { "pond.md": "Drain it" },
        { _tag: "New", title: "Pond plan", project: hidden },
      );

      const open = yield* record();
      const session = yield* upload([start, shown(-3, secret), shown(-2, plan), shown(-1, open)]);
      const limited = yield* hub.grant(hub.owner, "read", [project]);
      yield* hub.setSessionAccess(hub.owner, limited.id, true);

      assert.equal((yield* saves(session, dashboard)).length, 3);
      assert.deepEqual(
        (yield* saves(session, limited.client)).map(({ title: shownTitle }) => shownTitle),
        [title],
      );
    }),
  ),
);

test(
  "a copy of a conversation lists its saves at the copy's own steps",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, shown, upload, record, saves } = yield* outcomes;
      const receipt = yield* record();
      const native = randomUUID();
      const saving = [start, called(-3, "ls"), shown(-2, receipt)];
      yield* upload(saving, { native });
      const copy = yield* upload([...saving, called(-1, "pwd")], { forkedFrom: native });
      assert.match(yield* saves(copy), [{ source: { session: copy, from: 2 } }]);
    }),
  ),
);

test(
  "a list shows a replaced decision as replaced and leaves out what was deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, shown, upload, record, saveVersion, saves, dashboard, project } =
        yield* outcomes;

      const decision = yield* record({ kind: "decision", title: "Print the lid in PLA" });
      const result = yield* record({ title: "PLA warps" });
      const drawing = yield* saveVersion({ "lid.md": "One" });

      const session = yield* upload([
        start,
        shown(-4, decision),
        shown(-3, result),
        shown(-2, drawing),
      ]);

      assert.match(yield* saves(session), [
        { kind: "decision", replaced: false },
        { kind: "result" },
        { kind: "library" },
      ]);

      yield* record({ kind: "decision", title: "Print it in PETG", replaces: decision.recordId });
      yield* dashboard("DeleteRecord", { projectId: project, recordId: result.recordId });
      yield* dashboard("TrashFromLibrary", { item: drawing.item, version: null });
      assert.match(yield* saves(session), [{ title: "Print the lid in PLA", replaced: true }]);
      assert.equal((yield* saves(session)).length, 1);
    }),
  ),
);

test(
  "a problem update links back to the problem from the writing session and disappears when deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, shown, upload, saves, editor, project: projectId } = yield* outcomes;

      const report = yield* editor.client("ReportProblem", {
        projectId,
        commandId: randomUUID(),
        title: "The slicer needs a spool",
      });

      const problem = report.recordId;
      const text = "Test the spool sensor in #41.";

      const receipt = yield* editor.client("PostProblemUpdate", {
        projectId,
        problem,
        commandId: randomUUID(),
        text,
      });

      const session = yield* upload([start, shown(-2, report), shown(-1, receipt)]);

      assert.match(yield* saves(session), [
        { kind: "problem", problem, source: { session, from: 1 } },
        {
          kind: "update",
          record: receipt.recordId,
          problem,
          title: text,
          source: { session, from: 2 },
        },
      ]);
      yield* editor.client("DeleteProblemUpdate", {
        projectId,
        updateId: receipt.recordId,
        version: 1,
      });
      assert.match(yield* saves(session), [{ kind: "problem", problem }]);
    }),
  ),
);
