import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "../history/testSessions.ts";
import { readDirectory } from "../projects/projectDirectory.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

import type { ActionRequest } from "@fleetfrog/protocol/dashboard/clientActions";

const setup = Effect.gen(function* () {
  const hub = yield* sessionLibrary;
  const { editor, owner } = hub;
  const page = approvalPage(hub, owner);

  const change = Effect.fnUntraced(function* (
    area: string,
    action: string,
    input: (typeof ActionRequest.Type)["input"],
    target?: string,
  ) {
    const { revision } = yield* editor.client("Actions", { area, ...(target && { target }) });
    assert(revision);

    return yield* editor.client("Act", { revision, action, input });
  });

  const review = Effect.fnUntraced(function* (reply: unknown) {
    const { requestId } = yield* receiptOf(reply);
    const shown = waiting(yield* page.show(requestId));

    return { shown, approve: page.approve(requestId, shown.revision) };
  });

  return { ...hub, change, review };
});

test(
  "edits and separations keep report counts, and only the owner can dismiss or reopen",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project: projectId, change, review, reader } = yield* setup;

      const report = (title: string) =>
        editor.client("ReportProblem", { projectId, commandId: randomUUID(), title });

      const { recordId: problem } = yield* report("Pump is dry");
      const { recordId: duplicate } = yield* report("No water");
      yield* editor.client("MergeProblems", { projectId, problem: duplicate, into: problem });

      const update = (action: string, fields: (typeof ActionRequest.Type)["input"]) =>
        change("problem", action, { problem, ...fields }, problem);

      const read = editor.client("ReadProblems", { projectId });
      const description = "Pressure drops to zero on startup.";
      yield* update("EditProblem", {
        title: "The pump is dry",
        description,
        workaround: "Prime it",
      });

      for (const length of [81, 241]) {
        assert.match(
          yield* Effect.flip(
            update("EditProblem", { title: "z".repeat(length), workaround: null }),
          ),
          {
            _tag: "InvalidAction",
            reason: "Keep the title to 80 characters. Move the details to the description.",
          },
        );
      }

      assert.match(yield* read, [{ title: "The pump is dry", workaround: "Prime it", reports: 2 }]);
      const merged = yield* review(yield* update("DismissProblem", { dismiss: true }));
      assert.equal((yield* merged.approve)._tag, "Finished");
      assert.equal(
        (yield* Effect.flip(update("SeparateProblem", { duplicate })))._tag,
        "InvalidAction",
      );
      const open = yield* review(yield* update("ReopenProblem", { reopen: true }));
      assert.equal((yield* open.approve)._tag, "Finished");
      yield* update("SeparateProblem", { duplicate });
      const first = yield* review(yield* update("DismissProblem", { dismiss: true }));
      assert.match(first.shown.findings, {
        problemReview: { reports: 1, description, workaround: "Prime it" },
      });
      yield* update("EditProblem", { title: "Prime pump", workaround: null });
      assert.equal((yield* first.approve)._tag, "Waiting");
      const dismissal = yield* review(yield* update("DismissProblem", { dismiss: true }));
      assert.equal((yield* dismissal.approve)._tag, "Finished");
      const current = Effect.map(read, (rows) => rows.find((row) => row.problemId === problem));
      assert.match(yield* current, {
        title: "Prime pump",
        description,
        status: "dismissed",
        workaround: null,
        reports: 1,
      });
      const reopening = yield* review(yield* update("ReopenProblem", { reopen: true }));
      assert.equal((yield* current)?.status, "dismissed");
      assert.equal((yield* reopening.approve)._tag, "Finished");
      assert.match(yield* current, { status: "open", reports: 1, description });
      yield* update("EditProblem", { title: "Prime pump", description: null, workaround: null });
      assert.match(yield* current, { description: null, reports: 1 });
      assert.equal(
        (yield* Effect.flip(reader.client("Actions", { area: "problem", target: problem })))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "editors can organise groups and icons but deleting a group requires approval and keeps projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, change, review, account, database } = yield* setup;
      const area = "project-groups";
      const list = editor.client("Actions", { area });
      const id = randomUUID();
      const group = { id, name: "Garden", color: null };
      const icon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAg==";
      const before = yield* list;
      yield* change(area, "SaveProjectGroup", {
        group: { ...group, icon: "treepine" },
        projects: [],
      });
      assert.match((yield* list).current, { groups: [{ icon: "tree-pine" }] });
      yield* change(area, "SaveProjectGroup", { group: { ...group, icon }, projects: [project] });
      assert.match((yield* list).current, { groups: [{ icon: { uploaded: true } }] });
      yield* change(area, "SaveProjectGroup", {
        group: { ...group, name: "Orchard" },
        projects: [project],
      });
      assert.match(yield* readDirectory(account).pipe(Effect.provide(database)), {
        groups: [{ icon }],
      });

      const duplicate = change(area, "SaveProjectGroup", {
        group: { ...group, id: randomUUID(), name: "orchard" },
        projects: [],
      });

      assert.equal((yield* Effect.flip(duplicate))._tag, "InvalidAction");
      assert(before.revision);
      assert.equal(
        (yield* Effect.flip(
          editor.client("Act", {
            action: "ArrangeProjectGroups",
            revision: before.revision,
            input: { groupIds: [id] },
          }),
        ))._tag,
        "ActionChanged",
      );
      yield* change(area, "SetProjectAppearance", {
        projectId: project,
        revision: 1,
        groupId: id,
        icon: "treepine",
      });

      const appearance = { projectId: project, revision: 2, groupId: id };

      const invalid = change(area, "SetProjectAppearance", {
        ...appearance,
        groupId: randomUUID(),
      });

      assert.equal((yield* Effect.flip(invalid))._tag, "InvalidAction");
      yield* change(area, "SetProjectAppearance", appearance);

      const deletion = yield* review(
        yield* change(area, "DeleteProjectGroup", { deleteGroup: id }),
      );

      assert.match(deletion.shown.findings, { groupReview: { name: "Orchard", members: 1 } });
      assert.equal((yield* deletion.approve)._tag, "Finished");
      assert.match((yield* list).current, {
        groups: [],
        appearances: [{ projectId: project, groupId: null, icon: "tree-pine" }],
      });
    }),
  ),
);

test(
  "the owner can review every line of the closing note before reopening a problem",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project: projectId, change, review } = yield* setup;

      const { recordId: problem } = yield* editor.client("ReportProblem", {
        projectId,
        commandId: randomUUID(),
        title: "Pump is dry",
      });

      const note = "Replaced the seal.\nChecked the pressure.";
      yield* editor.client("CloseProblem", {
        projectId,
        commandId: randomUUID(),
        problem,
        as: "fixed",
        note,
      });
      const request = yield* change("problem", "ReopenProblem", { problem, reopen: true }, problem);
      assert.match((yield* review(request)).shown.findings, { problemReview: { note } });
    }),
  ),
);

test(
  "a matching inferred thread title disambiguates a move from listing through approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { database, owner, editor, record, setSessionAccess, otherProject, change, review } =
        yield* setup;

      yield* setSessionAccess(owner, editor.id, true);
      const at = "2026-09-01T10:00:00.000Z";

      const [session, other] = yield* record([
        { at, events: [{ at, kind: "user", body: "Check the pump" }] },
        { at, events: [{ at, kind: "user", body: "Test the seal" }] },
      ]);

      assert(other);
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`insert into history_threads(owner,thread,session,title,current,inferred)
        select owner,${"t3-code:" + other},session,'Check the pump',true,true
        from history_sessions where session=${other}`;

      const ask = yield* change(
        "move-session",
        "MoveSession",
        { session, project: otherProject },
        session,
      );

      const move = yield* review(ask);
      assert.match(move.shown.findings, {
        moveReview: { title: `Check the pump (${session.slice(-8)})` },
      });
      assert.equal((yield* move.approve)._tag, "Finished");
    }),
  ),
);

test(
  "moving a conversation rechecks session access at approval and moves its subagents",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        record,
        editor,
        reader,
        owner,
        setSessionAccess,
        change,
        review,
        project,
        otherProject,
      } = yield* setup;

      const at = "2026-09-01T10:00:00.000Z";

      const [session] = yield* record([
        { at, events: [{ at, kind: "user", body: "Check the pump" }] },
      ]);

      const [child] = yield* record([{ at, parent: session }]);

      const ask = change(
        "move-session",
        "MoveSession",
        { session, project: otherProject },
        session,
      );

      assert.equal((yield* Effect.flip(ask))._tag, "Denied");
      yield* setSessionAccess(owner, editor.id, true);
      const first = yield* review(yield* ask);
      assert.match(first.shown.findings, { moveReview: { from: project, subagents: 1 } });
      yield* setSessionAccess(owner, editor.id, false);
      assert((yield* first.approve)._tag !== "Finished");
      const read = (id: typeof session) => reader.client("Session", { session: id, from: 0 });
      assert.equal((yield* read(session)).session.project, project);
      yield* setSessionAccess(owner, editor.id, true);
      const move = yield* review(yield* ask);
      assert.equal((yield* move.approve)._tag, "Finished");
      assert.equal((yield* read(session)).session.project, otherProject);
      assert.equal((yield* read(child)).session.project, otherProject);
    }),
  ),
);

test(
  "moving an unassigned session grants destination readers access but a previous project still restricts it",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        editor,
        owner,
        reader,
        change,
        review,
        project,
        otherProject,
        record,
        limitReader,
        setSessionAccess,
      } = yield* setup;

      yield* setSessionAccess(owner, editor.id, true);
      yield* limitReader([otherProject]);
      const [unassigned, assigned] = yield* record([{ project: null }, { project }]);
      assert(assigned);

      const move = (session: typeof unassigned) =>
        change("move-session", "MoveSession", { session, project: otherProject }, session).pipe(
          Effect.flatMap(review),
        );

      const read = (session: typeof unassigned) => reader.client("Session", { session, from: 0 });
      assert.equal((yield* Effect.flip(read(unassigned)))._tag, "Denied");

      const first = yield* move(unassigned);
      assert.match(first.shown.findings, {
        moveReview: {
          source: null,
          destination: `Orchard (${otherProject.slice(0, 8)})`,
          earlier: false,
          title: `Untitled session (${unassigned.slice(-8)})`,
        },
      });
      assert.equal((yield* first.approve)._tag, "Finished");
      assert.equal((yield* read(unassigned)).session.project, otherProject);

      const second = yield* move(assigned);
      assert.match(second.shown.findings, {
        moveReview: {
          source: `Orchard (${project.slice(0, 8)})`,
          destination: `Orchard (${otherProject.slice(0, 8)})`,
          earlier: false,
        },
      });
      assert.equal((yield* second.approve)._tag, "Finished");
      assert.equal((yield* Effect.flip(read(assigned)))._tag, "Denied");
    }),
  ),
);

test(
  "a conversation keeps its title and each copy keeps its own project access after a move",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        copyFinder,
        editor,
        owner,
        reader,
        change,
        review,
        otherProject,
        record,
        limitReader,
        setSessionAccess,
      } = yield* setup;

      yield* setSessionAccess(owner, editor.id, true);
      yield* limitReader([otherProject]);
      const at = "2026-09-01T10:00:00.000Z";

      const shared = [
        { kind: "user", at, body: "Check the pump" },
        { kind: "assistant", at, body: "Check the seal" },
      ];

      const [session, copy, unassigned] = yield* record([
        { at, events: [...shared, { kind: "assistant", at, body: "Run the pump" }] },
        { at, events: shared },
        { at, events: shared, project: null },
      ]);

      assert(copy && unassigned);
      yield* copyFinder.findCopies;

      const ask = change(
        "move-session",
        "MoveSession",
        { session, project: otherProject },
        session,
      );

      const move = yield* review(yield* ask);
      assert.match(move.shown.findings, { moveReview: { title: "Check the pump", copies: 2 } });
      yield* copyFinder.findCopies;
      assert.equal((yield* move.approve)._tag, "Finished");
      const read = (id: typeof session) => reader.client("Session", { session: id, from: 0 });
      assert.equal((yield* Effect.flip(read(session)))._tag, "Denied");
      assert.equal((yield* read(unassigned)).session.project, otherProject);
    }),
  ),
);
