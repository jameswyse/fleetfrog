import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { common, header, line, origin, setup } from "../history/testHistory.ts";
import { librarySetup } from "../library/testLibrary.ts";

const result = (projectId: string) =>
  ({
    projectId,
    commandId: randomUUID(),
    kind: "result",
    title: "Revision seven fits",
    explanation: "Measured after cooling.",
  }) as const;

test(
  "only the signed-in owner can confirm a current result or delete a record",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, owner, rpc, signIn, url, database } = yield* setup;
      const input = result(project);
      const { recordId } = yield* editor.client("Record", input);
      const target = { projectId: project, recordId };
      assert.equal((yield* Effect.flip(reader.client("Record", result(project))))._tag, "Denied");
      const other = yield* signIn("other");

      for (const _tag of ["ConfirmRecord", "DeleteRecord"] as const) {
        for (const { client } of [reader, editor]) {
          assert.equal((yield* Effect.flip(client(_tag, target)))._tag, "Denied");
        }

        assert.equal((yield* rpc("", { _tag, ...target })).outcome, "Denied");
        assert.equal((yield* rpc(other, { _tag, ...target })).outcome, "Denied");
        assert.equal((yield* rpc(owner, { _tag, ...target }, randomUUID())).outcome, "Denied");
      }

      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const read = reader.client("ReadRecords", { projectId: project });
      assert.match(yield* read, [
        { recordId, recordedBy: editor.id, confirmedAt: null, source: null },
      ]);
      yield* dashboard("ConfirmRecord", target);
      yield* dashboard("ConfirmRecord", target);
      assert((yield* read)[0]?.confirmedAt);
      const decision = yield* editor.client("Record", { ...result(project), kind: "decision" });
      assert.equal(
        (yield* Effect.flip(dashboard("ConfirmRecord", { ...target, recordId: decision.recordId })))
          ._tag,
        "Conflict",
      );
      yield* dashboard("DeleteRecord", target);
      assert.equal((yield* Effect.flip(editor.client("Record", input)))._tag, "Conflict");
      assert.deepEqual(
        (yield* read).map((r) => r.recordId),
        [decision.recordId],
      );
      yield* dashboard("DeleteRecord", target);

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const entries = yield* recordedEntries(sql, ["Projects"]);
      assert.deepEqual(
        entries.slice(-4).map(({ detail, by }) => [detail?.change, by?.viaClient ?? false]),
        [
          ["RecordAdded", true],
          ["RecordConfirmed", false],
          ["RecordAdded", true],
          ["RecordDeleted", false],
        ],
      );
      assert.notContains(JSON.stringify(entries), input.title);
    }),
  ),
);

test(
  "a result the owner writes is confirmed as it's saved, and a client's never is",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, url, owner } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const claim = yield* editor.client("Record", result(project));
      const read = dashboard("ReadRecords", { projectId: project, earlier: true });

      const own = { ...result(project), title: "Revision eight fits", replaces: claim.recordId };
      const { recordId } = yield* dashboard("Record", own);
      assert.equal((yield* dashboard("Record", own)).status, "Unchanged");
      yield* dashboard("Record", { ...result(project), kind: "decision" });
      const [decision, mine, theirs] = yield* read;
      assert.match(decision, { kind: "decision", confirmedAt: null, recordedBy: null });
      assert.match(mine, { recordId, recordedBy: null });
      assert(mine?.confirmedAt);
      assert.match(theirs, { recordId: claim.recordId, confirmedAt: null });

      yield* editor.client("Record", { ...result(project), replaces: recordId });
      assert.match((yield* read)[0], { recordedBy: editor.id, confirmedAt: null });
    }),
  ),
);

test(
  "the owner's edit keeps a link to a version in the trash, and can remove one that isn't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, dashboard, save } = yield* librarySetup;
      const { item, version } = yield* save({ "lid.stl": "solid lid" });
      yield* save(
        { "lid.stl": "solid lid 2" },
        { to: { _tag: "Version", item, expectedVersion: version } },
      );
      const claim = { ...result(project), library: { item, version } };
      const { recordId } = yield* editor.client("Record", claim);
      const read = dashboard("ReadRecords", { projectId: project });

      for (const trashed of [version, null]) {
        yield* dashboard("TrashFromLibrary", { item, version: trashed });
        const [before] = yield* read;
        assert(before);
        assert.equal(before.library, null);

        const edit = {
          ...result(project),
          title: "It fits",
          replaces: before.recordId,
          ...(trashed === null && { library: { item, version } }),
        };

        yield* dashboard("Record", edit);
        assert.equal((yield* dashboard("Record", edit)).status, "Unchanged");
        yield* dashboard("RestoreToLibrary", { item, version: trashed });
        assert.match(yield* read, [{ title: "It fits", library: { item, version } }]);
      }

      const [linked] = yield* read;
      assert(linked);
      assert.notEqual(linked.recordId, recordId);
      yield* dashboard("Record", { ...result(project), replaces: linked.recordId });
      const [unlinked] = yield* read;
      assert(unlinked);
      assert.equal(unlinked.library, null);
      yield* dashboard("TrashFromLibrary", { item, version: null });
      const late = { ...result(project), replaces: unlinked.recordId, library: { item, version } };
      assert.equal((yield* Effect.flip(dashboard("Record", late)))._tag, "LibraryVersionMissing");
    }),
  ),
);

test(
  "one competing replacement wins and removing it restores the last surviving result",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, url, owner } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const original = result(project);
      const { recordId } = yield* editor.client("Record", original);
      const target = { projectId: project, recordId };
      const replace = { ...result(project), replaces: recordId, title: "Revision eight fits" };
      assert.equal(
        (yield* Effect.flip(editor.client("Record", { ...replace, kind: "decision" })))._tag,
        "Conflict",
      );

      const attempts = yield* Effect.forEach(
        [replace, { ...replace, commandId: randomUUID() }],
        (input) => Effect.result(editor.client("Record", input)),
        { concurrency: "unbounded" },
      );

      assert.deepEqual(
        attempts.map((r) => (r._tag === "Failure" ? r.failure._tag : r.success.status)).toSorted(),
        ["Conflict", "Recorded"],
      );
      assert.match(yield* editor.client("Record", original), { recordId, status: "Unchanged" });
      assert.equal(
        (yield* Effect.flip(editor.client("Record", { ...original, title: "Changed" })))._tag,
        "Conflict",
      );
      assert.equal((yield* Effect.flip(dashboard("ConfirmRecord", target)))._tag, "Conflict");
      const read = dashboard("ReadRecords", { projectId: project });
      const [next] = yield* read;
      assert(next);
      assert.equal((yield* read).length, 1);
      assert.match(yield* dashboard("ReadRecords", { projectId: project, earlier: true }), [
        { replacedBy: null },
        { recordId, replacedBy: next.recordId },
      ]);
      yield* dashboard("DeleteRecord", { ...target, recordId: next.recordId });
      assert.match(yield* read, [{ recordId, replacedBy: null }]);
    }),
  ),
);

test(
  "records follow project grants and disappear on project or account deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, owner, grant, rpc, create, database, users, sessions, signIn } =
        yield* setup;

      const other = randomUUID();
      yield* create(other);

      const { client } = yield* grant(owner, {
        _tag: "IssueReader",
        id: randomUUID(),
        label: "Selected",
        projects: [project],
      });

      const saved = yield* editor.client("Record", result(project));
      yield* editor.client("Record", result(other));
      assert.match(yield* client("ReadRecords", { projectId: project }), [{ projectId: project }]);
      assert.equal(
        (yield* Effect.flip(client("ReadRecords", { projectId: other, earlier: true })))._tag,
        "Denied",
      );
      assert.equal(
        (yield* Effect.flip(
          editor.client("Record", {
            ...result(other),
            replaces: saved.recordId,
          }),
        ))._tag,
        "Conflict",
      );
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Delete",
          projectId: project,
          commandId: randomUUID(),
          revision: 2,
        })).outcome,
        "Success",
      );
      assert.equal((yield* Effect.flip(editor.client("Record", result(project))))._tag, "Denied");
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));

      const remaining = sql`select owner,project_id from project_records`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Array(Schema.Struct({ owner: UserId, project_id: Schema.String })),
          ),
        ),
      );

      const rows = yield* remaining;
      assert.match(rows, [{ project_id: other }]);
      const [row] = rows;
      assert(row);
      yield* signIn("other");
      yield* users.remove(row.owner, sessions.endForUser(row.owner));
      assert.deepEqual(yield* remaining, []);
    }),
  ),
);

test(
  "a record links only to a readable source, including after a move, quarantine or purge",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        editor,
        reader,
        owner,
        rpc,
        project,
        history,
        machineId,
        key,
        position,
        create,
        database,
      } = yield* setup;

      const input = result(project);
      const receipt = yield* editor.client("Record", input);
      const read = reader.client("ReadRecords", { projectId: project });

      const pieces = [
        header,
        line({
          ...common,
          kind: "call",
          call: "one",
          name: "mcp__fleetfrog__record",
          body: JSON.stringify(input),
        }),
        line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) }),
      ];

      const batch = { ...key, position, target: pieces.length, pieces };

      const fork = {
        ...batch,
        session: randomUUID(),
        origin: { ...origin, forkedFrom: key.session },
      };

      assert.equal((yield* history.append(machineId, fork))._tag, "Position");
      assert.match(yield* read, [{ source: null }]);
      assert.equal((yield* history.append(machineId, batch))._tag, "Position");
      const linked = [{ source: { session: key.session } }];
      assert.match(yield* read, linked);
      assert.match(yield* editor.client("ReadRecords", { projectId: project }), [{ source: null }]);

      for (const event of [
        { kind: "assistant", body: JSON.stringify(receipt) },
        {
          kind: "result",
          call: "one",
          body: JSON.stringify([
            { ...receipt, commandId: randomUUID() },
            { ...receipt, projectId: randomUUID() },
          ]),
        },
        { kind: "result", call: "one", body: `See record ${receipt.recordId}` },
        {
          kind: "result",
          call: "one",
          body: JSON.stringify(yield* editor.client("Record", input)),
        },
      ]) {
        const reply = yield* history.append(machineId, {
          ...batch,
          session: randomUUID(),
          pieces: [header, line({ ...common, ...event })],
          target: 2,
        });

        assert.equal(reply._tag, "Position");
        assert.match(yield* read, linked);
      }

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`update history_access set quarantined=true`;
      assert.match(yield* read, [{ source: null }]);
      yield* sql`update history_access set quarantined=false`;
      const other = randomUUID();
      yield* create(other, editor.client, "remote:example.test/other");
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Update",
          id: reader.id,
          revision: 2,
          label: "Selected",
          projects: [project],
          historyRead: true,
        })).outcome,
        "Success",
      );
      assert.match(yield* read, linked);
      assert.equal(
        (yield* rpc(owner, { _tag: "Move", from: project, project: other, session: key.session }))
          .outcome,
        "Success",
      );
      assert.match(yield* read, [{ source: null }]);
      const duplicate = randomUUID();
      assert.equal(
        (yield* history.append(machineId, { ...batch, session: duplicate }))._tag,
        "Position",
      );
      assert.match(yield* read, [{ source: null }]);
      assert.match((yield* rpc(owner, { _tag: "ReadRecords", projectId: project })).value, [
        { source: null },
      ]);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: duplicate, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match(yield* read, [{ source: null }]);
      assert.match((yield* rpc(owner, { _tag: "ReadRecords", projectId: project })).value, linked);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: key.session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match((yield* rpc(owner, { _tag: "ReadRecords", projectId: project })).value, [
        { source: null, title: input.title },
      ]);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: fork.session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.deepEqual(
        yield* sql`select session from history_sessions where purged and fork_seen_at is not null`,
        [],
      );
    }),
  ),
);

test(
  "a fork uploaded before the next parent scan cannot claim a copied receipt",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position } = yield* setup;

      const first = yield* history.append(machineId, {
        ...key,
        position,
        target: 1,
        pieces: [header],
      });

      assert(first._tag === "Position");
      const input = result(project);
      const receipt = yield* editor.client("Record", input);

      const call = (id: string, data: typeof input, reply: typeof receipt) => [
        line({
          ...common,
          kind: "call",
          call: id,
          name: "mcp__fleetfrog__record",
          body: JSON.stringify(data),
        }),
        line({ ...common, kind: "result", call: id, body: JSON.stringify(reply) }),
      ];

      const pieces = call("one", input, receipt);
      const read = reader.client("ReadRecords", { projectId: project });
      const session = randomUUID();

      const fork = yield* history.append(machineId, {
        ...key,
        session,
        origin: { ...origin, forkedFrom: key.session },
        position,
        target: 3,
        pieces: [header, ...pieces],
      });

      assert(fork._tag === "Position");
      assert.match(yield* read, [{ source: null }]);
      yield* history.append(machineId, { ...key, position: first.position, target: 3, pieces });
      assert.match(yield* read, [{ source: { session: key.session } }]);
      const later = result(project);
      const saved = yield* editor.client("Record", later);
      yield* history.append(machineId, {
        ...key,
        session,
        position: fork.position,
        target: 5,
        pieces: call("two", later, saved),
      });
      assert.match(yield* read, [
        { recordId: saved.recordId, source: { session } },
        { recordId: receipt.recordId, source: { session: key.session } },
      ]);
    }),
  ),
);

test(
  "a wrapper can return several receipts, including the same one twice in a session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position } = yield* setup;
      const first = yield* editor.client("Record", result(project));
      const second = yield* editor.client("Record", { ...result(project), kind: "decision" });
      const output = `Saved: ${JSON.stringify(first)}\n  ${JSON.stringify(second, null, 2)} done`;

      const pieces = [
        header,
        line({ ...common, kind: "result", call: "one", body: "Output:\n" + output }),
        line({ ...common, kind: "result", call: "two", body: "Saved: " + JSON.stringify(first) }),
      ];

      yield* history.append(machineId, { ...key, position, pieces, target: pieces.length });
      const records = yield* reader.client("ReadRecords", { projectId: project });
      assert.deepEqual(
        records.map((r) => r.source?.session),
        [key.session, key.session],
      );
    }),
  ),
);

test(
  "a pending project edit leaves the saved project's records readable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, database } = yield* setup;
      const { recordId } = yield* editor.client("Record", result(project));
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`update projects set pending='{}',attempt=gen_random_uuid() where project_id=${project}`;
      assert.match(yield* reader.client("ReadRecords", { projectId: project }), [{ recordId }]);
    }),
  ),
);
