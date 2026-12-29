import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { header } from "../history/testHistory.ts";
import { sessionLibrary } from "../history/testSessions.ts";
import { librarySetup } from "../library/testLibrary.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const ask = Effect.fnUntraced(function* (
  editor: Effect.Success<typeof librarySetup>["editor"],
  area: string,
  target: string,
  action: string,
  input: Record<string, string | number>,
) {
  const { revision } = yield* editor.client("Actions", { area, target });
  assert(revision);

  return yield* editor.client("Act", { action, input, revision }).pipe(Effect.flatMap(receiptOf));
});

test(
  "a deletion rejected by the project runner is reported to the owner and client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { socket, owner, editor, project: projectId, sql } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);
      yield* sql`update projects set saved=jsonb_set(saved::jsonb,'{revision}','999'::jsonb)::text where project_id=${projectId}`;

      const { requestId } = yield* ask(editor, "delete-project", projectId, "DeleteProject", {
        projectId,
      });

      const first = waiting(yield* page.show(requestId));
      assert.match(yield* page.approve(requestId, first.revision), {
        _tag: "Finished",
        done: 0,
        outcome: { _tag: "Failed" },
      });
      assert.match(
        (yield* editor.client("Actions", { area: "requests", target: requestId })).current,
        [{ requestId, state: "Failed" }],
      );
    }),
  ),
);

test(
  "deleting a project requires fresh approval for new records and leaves the saved files",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        socket,
        owner,
        editor,
        project: projectId,
        dashboard,
        save,
        sql,
      } = yield* librarySetup;

      const page = approvalPage({ dashboard: socket }, owner);

      const { item } = yield* save(
        { "diagram.md": "Water" },
        { to: { _tag: "New", project: projectId, title: "Layout" } },
      );

      yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId,
        title: "The valve leaks",
      });

      const { requestId } = yield* ask(editor, "delete-project", projectId, "DeleteProject", {
        projectId,
      });

      const first = waiting(yield* page.show(requestId));
      assert.match(first.findings, {
        _tag: "DeleteProject",
        records: [],
        openProblems: ["The valve leaks"],
        items: 1,
      });
      yield* editor.client("Record", {
        projectId,
        commandId: randomUUID(),
        kind: "decision",
        title: "Use copper",
      });
      const next = waiting(yield* page.approve(requestId, first.revision));
      assert.match(next.findings, { records: ["Use copper"] });
      assert.equal((yield* page.approve(requestId, next.revision))._tag, "Finished");
      assert.equal((yield* page.approve(requestId, next.revision))._tag, "Finished");
      assert.deepEqual(yield* sql`select 1 from projects where project_id=${projectId}`, []);
      assert.match(yield* dashboard("LibraryItem", { item }), { title: "Layout", project: null });
      assert.equal(
        (yield* recordedEntries(sql)).filter((r) => r.event._tag === "ActionApproved").length,
        1,
      );
    }),
  ),
);

test(
  "reviewing a result shows the earlier result that returns, and confirming it invalidates the review",
  liveEffect(() =>
    Effect.gen(function* () {
      const { socket, owner, editor, project: projectId, dashboard } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);
      const record = { projectId, kind: "result", title: "One valve" } as const;
      const earlier = yield* editor.client("Record", { ...record, commandId: randomUUID() });

      const { recordId } = yield* editor.client("Record", {
        ...record,
        title: "Two valves",
        commandId: randomUUID(),
        replaces: earlier.recordId,
      });

      const { requestId } = yield* ask(editor, "delete-record", recordId, "DeleteRecord", {
        recordId,
      });

      const first = waiting(yield* page.show(requestId));
      assert.match(first.findings, { previous: "One valve", confirmed: false });
      yield* dashboard("ConfirmRecord", { projectId, recordId });
      const next = waiting(yield* page.approve(requestId, first.revision));
      assert.match(next.findings, { confirmed: true });
      yield* page.approve(requestId, next.revision);
      assert.match(yield* dashboard("ReadRecords", { projectId }), [
        { recordId: earlier.recordId },
      ]);
    }),
  ),
);

test(
  "deleting a problem includes all its reports and a further report needs another review",
  liveEffect(() =>
    Effect.gen(function* () {
      const { socket, owner, editor, project: projectId, dashboard, sql } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);

      const { recordId } = yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId,
        title: "Pressure low",
      });

      const { requestId } = yield* ask(editor, "delete-record", recordId, "DeleteRecord", {
        recordId,
      });

      const first = waiting(yield* page.show(requestId));
      yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId,
        problem: recordId,
      });
      const next = waiting(yield* page.approve(requestId, first.revision));
      assert.match(next.findings, { kind: "problem", reports: 2 });

      const duplicate = yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId,
        title: "Low\u200B pressure",
      });

      yield* editor.client("MergeProblems", {
        projectId,
        problem: duplicate.recordId,
        into: recordId,
      });
      const merged = waiting(yield* page.approve(requestId, next.revision));
      assert.match(merged.findings, {
        kind: "problem",
        reports: 3,
        mergedTitles: ["Low\uFFFD pressure"],
      });
      assert.equal(merged.name, "Pressure low (merged with Low\uFFFD pressure)");

      const legacy = yield* editor.client("ReportProblem", {
        commandId: randomUUID(),
        projectId,
        title: "Pressure below the threshold",
      });

      yield* sql`update project_records set title=${"x".repeat(240)} where record_id=${legacy.recordId}`;

      yield* editor.client("MergeProblems", {
        projectId,
        problem: legacy.recordId,
        into: recordId,
      });
      const expanded = waiting(yield* page.approve(requestId, merged.revision));
      assert.equal(
        expanded.name,
        "Pressure low (merged with Low\uFFFD pressure and 1 more merged problem)",
      );
      assert.match(expanded.findings, { reports: 4 });

      const { recordId: updateId } = yield* editor.client("PostProblemUpdate", {
        projectId,
        commandId: randomUUID(),
        problem: duplicate.recordId,
        text: "Check the valve",
      });

      const posted = waiting(yield* page.approve(requestId, expanded.revision));
      assert.match(posted.findings, { updateTexts: ["Check the valve"] });
      yield* editor.client("EditProblemUpdate", {
        projectId,
        updateId,
        version: 1,
        text: "Check the pump",
      });
      const edited = waiting(yield* page.approve(requestId, posted.revision));
      assert.match(edited.findings, { updateTexts: ["Check the pump"] });
      yield* page.approve(requestId, edited.revision);
      assert.deepEqual(yield* dashboard("ReadProblems", { projectId }), []);
    }),
  ),
);

test(
  "erasing from the Trash requires approval for the same item or version still in the Trash",
  liveEffect(() =>
    Effect.gen(function* () {
      const { socket, owner, editor, dashboard, save } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);
      const { item } = yield* save({ "one.md": "a" });
      yield* save({ "two.md": "b" }, { to: { _tag: "Version", item, expectedVersion: 1 } });

      for (const version of [1, null]) {
        const target = { item, version };

        const erase = Effect.gen(function* () {
          yield* editor.client("TrashFromLibrary", target);

          const receipt = yield* version === null
            ? ask(editor, "library-item", item, "DeleteLibraryItem", { item })
            : ask(editor, "library-version", item, "DeleteLibraryVersion", {
                item,
                version,
              });

          return receipt.requestId;
        });

        const stale = yield* erase;
        const previous = waiting(yield* page.show(stale));
        assert.equal(previous.problem, null);
        yield* dashboard("RestoreToLibrary", target);
        assert(waiting(yield* page.approve(stale, previous.revision)).problem);
        assert.match(yield* dashboard("LibraryItem", { item }), { item });

        const request = yield* erase;
        const current = waiting(yield* page.show(request));
        assert.equal(current.problem, null);

        if (version === null) {
          assert.match(current.findings, {
            _tag: "DeleteLibraryItem",
            versions: [{ version: 2, trashed: true, isNew: false }],
          });
        }

        assert.match(yield* dashboard("LibraryTrash", {}), [target]);
        yield* page.approve(request, current.revision);
        assert.deepEqual(yield* dashboard("LibraryTrash", {}), []);

        if (version !== null) {
          assert.match(yield* dashboard("LibraryItem", { item }), { versions: [{ version: 2 }] });
        }
      }

      assert.equal(
        (yield* Effect.flip(dashboard("LibraryItem", { item })))._tag,
        "LibraryItemMissing",
      );
    }),
  ),
);

test(
  "a version skips the Trash and only the version reviewed is lost, after rechecking links",
  liveEffect(() =>
    Effect.gen(function* () {
      const { socket, owner, editor, project: projectId, dashboard, save } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);
      const { item } = yield* save({ "one.md": "a", "two.md": "b" });
      const list = editor.client("Actions", { area: "library-version", target: item });
      const refused = yield* Effect.flip(list);
      assert(refused._tag === "InvalidAction" && refused.reason.includes("library-item"));
      yield* save({ "next.md": "c" }, { to: { _tag: "Version", item, expectedVersion: 1 } });

      yield* editor.client("ArchiveLibraryItem", { item });

      const { requestId } = yield* ask(editor, "library-version", item, "DeleteLibraryVersion", {
        item,
        version: 1,
      });

      const first = waiting(yield* page.show(requestId));
      assert.match(first.findings, {
        files: [{ path: "one.md" }, { path: "two.md" }],
        remaining: [2],
      });
      yield* editor.client("Record", {
        commandId: randomUUID(),
        projectId,
        title: "Tested",
        kind: "result",
        library: { item, version: 1 },
      });
      const next = waiting(yield* page.approve(requestId, first.revision));
      assert.match(next.findings, { records: [{ title: "Tested" }] });
      yield* page.approve(requestId, next.revision);
      assert.match(yield* dashboard("LibraryItem", { item }), { versions: [{ version: 2 }] });
      assert.deepEqual(yield* dashboard("LibraryTrash", {}), []);
      assert.match(yield* dashboard("ReadRecords", { projectId }), [
        { title: "Tested", library: null },
      ]);
    }),
  ),
);

test(
  "only an editor who can read sessions can ask, and no session text reaches requests or audit entries",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const {
        editor,
        reader,
        owner,
        record,
        setSessionAccess,
        database,
        history,
        machineId,
        key,
        position,
      } = hub;

      const page = approvalPage(hub, owner);
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const at = "2026-09-01T10:00:00.000Z";

      const [session, copy] = yield* record([
        { at, events: [{ kind: "user", at, body: "Private planting notes" }] },
        { at },
      ]);

      assert(copy);
      yield* sql`update history_sessions set copy_of=${session} where session=${copy}`;
      const area = "delete-session";
      const action = "DeleteSession";

      for (const client of [reader.client, editor.client]) {
        assert.equal(
          (yield* Effect.flip(client("Actions", { area, target: session })))._tag,
          "Denied",
        );
        assert.equal(
          (yield* Effect.flip(client("Act", { action, input: { session }, revision: "old" })))._tag,
          "Denied",
        );
      }

      yield* setSessionAccess(owner, editor.id, true);
      const { requestId } = yield* ask(editor, area, session, action, { session });
      const first = waiting(yield* page.show(requestId));
      assert.match(first.findings, { copies: 1, subagents: 0, title: "Private planting notes" });
      const writing = yield* Deferred.make<void>();

      const deciding = yield* Deferred.await(writing).pipe(
        Effect.andThen(page.approve(requestId, first.revision)),
        Effect.forkScoped,
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`update history_sessions set chain='another-upload' where session=${session}`;
          yield* Deferred.succeed(writing, undefined);
          yield* sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`.pipe(
            Effect.repeat({ until: (locks) => locks.length > 0 }),
          );
        }),
      );
      const written = waiting(yield* Fiber.join(deciding));
      assert(written.revision !== first.revision);
      yield* sql`insert into history_threads(owner,session,thread,current,inferred,title)
        select owner,session,'garden',true,true,'Orchard notes' from history_sessions where session=${session}`;
      const named = waiting(yield* page.approve(requestId, written.revision));
      assert.match(named.findings, { title: "Orchard notes" });
      yield* sql`insert into history_replacements(owner,session,target)
        select owner,session,10 from history_sessions where session=${copy}`;
      assert(waiting(yield* page.approve(requestId, named.revision)).problem);
      yield* sql`delete from history_replacements where session=${copy}`;
      yield* record([{ at, parent: copy }]);
      const next = waiting(yield* page.approve(requestId, named.revision));
      assert.match(next.findings, { copies: 1, subagents: 1 });
      yield* setSessionAccess(owner, editor.id, false);
      assert(waiting(yield* page.approve(requestId, next.revision)).problem);
      yield* setSessionAccess(owner, editor.id, true);
      yield* page.approve(requestId, next.revision);
      assert.deepEqual(yield* sql`select 1 from history_sessions where not purged`, []);
      assert.equal(
        (yield* history.append(machineId, {
          ...key,
          session,
          position,
          target: 1,
          pieces: [header],
        }))._tag,
        "Held",
      );
      const listed = yield* editor.client("Actions", { area: "requests", target: requestId });
      assert(JSON.stringify(listed).includes(session));
      assert(
        !JSON.stringify([
          listed,
          yield* sql`select * from approval_requests`,
          yield* recordedEntries(sql),
        ]).includes("Private planting notes"),
      );
    }),
  ),
);

test(
  "a client cannot ask outside its selection, cross owners or supply a session description",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        owner,
        project: projectId,
        editor,
        grant,
        signIn,
        setSessionAccess,
        save,
        key,
      } = yield* librarySetup;

      const limited = yield* grant(owner, "read", [projectId]);
      const stranger = yield* grant(yield* signIn("visitor", "user"), "edit");
      const { item } = yield* save({ "valve.md": "drawing" });

      const { recordId } = yield* editor.client("Record", {
        projectId,
        commandId: randomUUID(),
        title: "Save a drawing",
        kind: "decision",
      });

      for (const [area, target] of [
        ["delete-project", projectId],
        ["delete-record", recordId],
        ["library-version", item],
        ["delete-session", key.session],
      ] as const) {
        assert.equal(
          (yield* Effect.flip(limited.client("Actions", { area, target })))._tag,
          "Denied",
        );

        for (const id of [target, randomUUID()]) {
          const failure = yield* Effect.flip(stranger.client("Actions", { area, target: id }));
          assert.equal(failure._tag, area === "delete-session" ? "Denied" : "InvalidAction");
        }
      }

      yield* setSessionAccess(owner, editor.id, true);

      const invalid = yield* Effect.flip(
        editor.client("Act", {
          action: "DeleteSession",
          revision: "old",
          input: { session: key.session, reason: "private notes" },
        }),
      );

      assert.equal(invalid._tag, "InvalidAction");
      assert(!JSON.stringify(invalid).includes("private notes"));
    }),
  ),
);
