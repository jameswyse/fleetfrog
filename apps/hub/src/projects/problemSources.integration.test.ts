import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, origin, setup } from "../history/testHistory.ts";

const report = (projectId: string) => ({
  projectId,
  commandId: randomUUID(),
  title: "The lid warps in the sun",
  description: "Measured after cooling.",
});

test(
  "problems follow project grants and disappear on project or account deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, owner, grant, rpc, create, database, users, sessions, signIn } =
        yield* setup;

      const other = randomUUID();
      yield* create(other);

      const { client } = yield* grant(owner, "read", [project]);

      const saved = yield* editor.client("ReportProblem", report(project));
      yield* editor.client("ReportProblem", report(other));
      assert.match(yield* client("ReadProblems", { projectId: project }), [
        { problemId: saved.recordId },
      ]);
      assert.equal(
        (yield* Effect.flip(client("ReadProblems", { projectId: other })))._tag,
        "Denied",
      );
      assert.equal(
        (yield* Effect.flip(
          editor.client("ReportProblem", {
            projectId: other,
            commandId: randomUUID(),
            problem: saved.recordId,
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
      assert.equal(
        (yield* Effect.flip(editor.client("ReportProblem", report(project))))._tag,
        "Denied",
      );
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
  "a problem links only to a readable source, including after a move or purge",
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

      const input = report(project);
      const receipt = yield* editor.client("ReportProblem", input);
      const read = reader.client("ReadProblems", { projectId: project });

      const pieces = [
        header,
        line({
          ...common,
          kind: "call",
          call: "one",
          name: "mcp__fleetfrog__problems-report",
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
      assert.match(yield* editor.client("ReadProblems", { projectId: project }), [
        { source: null },
      ]);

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
        { kind: "result", call: "one", body: `See problem ${receipt.recordId}` },
        {
          kind: "result",
          call: "one",
          body: JSON.stringify(yield* editor.client("ReportProblem", input)),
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
      assert.match((yield* rpc(owner, { _tag: "ReadProblems", projectId: project })).value, [
        { source: null },
      ]);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: duplicate, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match(yield* read, [{ source: null }]);
      assert.match((yield* rpc(owner, { _tag: "ReadProblems", projectId: project })).value, linked);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: key.session, otherCopies: 0 })).outcome,
        "Success",
      );
      assert.match((yield* rpc(owner, { _tag: "ReadProblems", projectId: project })).value, [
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
      const input = report(project);
      const receipt = yield* editor.client("ReportProblem", input);

      const call = (id: string, data: typeof input, reply: typeof receipt) => [
        line({
          ...common,
          kind: "call",
          call: id,
          name: "mcp__fleetfrog__problems-report",
          body: JSON.stringify(data),
        }),
        line({ ...common, kind: "result", call: id, body: JSON.stringify(reply) }),
      ];

      const pieces = call("one", input, receipt);
      const read = reader.client("ReadProblems", { projectId: project });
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
      const later = report(project);
      const saved = yield* editor.client("ReportProblem", later);
      yield* history.append(machineId, {
        ...key,
        session,
        position: fork.position,
        target: 5,
        pieces: call("two", later, saved),
      });
      assert.match(yield* read, [
        { problemId: saved.recordId, source: { session, from: 4 } },
        { problemId: receipt.recordId, source: { session: key.session, from: 2 } },
      ]);
    }),
  ),
);

test(
  "a wrapper can return several receipts, including the same one twice in a session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position } = yield* setup;
      const first = yield* editor.client("ReportProblem", report(project));
      const second = yield* editor.client("ReportProblem", report(project));
      const output = `Saved: ${JSON.stringify(first)}\n  ${JSON.stringify(second, null, 2)} done`;

      const pieces = [
        header,
        line({ ...common, kind: "result", call: "one", body: "Output:\n" + output }),
        line({ ...common, kind: "result", call: "two", body: "Saved: " + JSON.stringify(first) }),
      ];

      yield* history.append(machineId, { ...key, position, pieces, target: pieces.length });
      const problems = yield* reader.client("ReadProblems", { projectId: project });
      assert.deepEqual(
        problems.map(({ source }) => source?.session),
        [key.session, key.session],
      );
    }),
  ),
);

test(
  "a pending project edit leaves the saved project's problems readable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, database } = yield* setup;
      const { recordId } = yield* editor.client("ReportProblem", report(project));
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`update projects set pending='{}',attempt=gen_random_uuid() where project_id=${project}`;
      assert.match(yield* reader.client("ReadProblems", { projectId: project }), [
        { problemId: recordId },
      ]);
    }),
  ),
);
