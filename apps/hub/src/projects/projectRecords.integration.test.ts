import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, origin, setup } from "../history/testHistory.ts";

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
      const { editor, reader, project, owner, rpc, signIn, url } = yield* setup;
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
  "a record links only to the readable original call, including after a move, quarantine or purge",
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

      for (const copy of [
        {
          ...batch,
          pieces: [
            header,
            line({
              ...common,
              kind: "call",
              call: "one",
              name: "Bash",
              body: JSON.stringify({ command: "echo fleetfrog-cli record --help" }),
            }),
            line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) }),
          ],
        },
        {
          ...batch,
          pieces: [header, line({ ...common, kind: "assistant", body: JSON.stringify(receipt) })],
          target: 2,
        },
        {
          ...batch,
          pieces: pieces.map((p) => p.replace("mcp__fleetfrog__record", "mcp__fleetfrog__locate")),
        },
      ]) {
        assert.equal(
          (yield* history.append(machineId, { ...copy, session: randomUUID() }))._tag,
          "Position",
        );
        assert.match(yield* read, linked);
      }

      const duplicate = randomUUID();
      assert.equal(
        (yield* history.append(machineId, { ...batch, session: duplicate }))._tag,
        "Position",
      );
      assert.match(yield* read, [{ source: null }]);
      assert.equal((yield* rpc(owner, { _tag: "Purge", session: duplicate })).outcome, "Success");
      assert.match(yield* read, linked);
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
      assert.match((yield* rpc(owner, { _tag: "ReadRecords", projectId: project })).value, linked);
      assert.equal((yield* rpc(owner, { _tag: "Purge", session: key.session })).outcome, "Success");
      assert.match((yield* rpc(owner, { _tag: "ReadRecords", projectId: project })).value, [
        { source: null, title: input.title },
      ]);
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
  "a shell can run two record commands but displaying a saved reply cannot claim either",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position } = yield* setup;
      const first = yield* editor.client("Record", result(project));
      const second = yield* editor.client("Record", { ...result(project), kind: "decision" });
      const read = reader.client("ReadRecords", { projectId: project });

      const append = (cmd: string, body: string, session: string) =>
        history.append(machineId, {
          ...key,
          session,
          position,
          target: 3,
          pieces: [
            header,
            line({
              ...common,
              kind: "call",
              call: "one",
              name: "exec_command",
              body: JSON.stringify({ cmd }),
            }),
            line({ ...common, kind: "result", call: "one", body }),
          ],
        });

      yield* append(
        "fleetfrog-cli record --help >/dev/null && cat receipt.json",
        JSON.stringify(first),
        randomUUID(),
      );
      assert.deepEqual(
        (yield* read).map((r) => r.source),
        [null, null],
      );

      const output = [first, second]
        .flatMap((r) => [
          JSON.stringify({ projectId: project, commandId: r.commandId }),
          JSON.stringify(r, null, 2),
        ])
        .join("\n");

      for (const cmd of [
        "echo record --project-id x --kind result --title Test >/dev/null && cat run.log",
        "grep -A7 'cd /tmp && fleetfrog-cli record --project-id x --kind result --title' run.log",
        `fleetfrog-cli record --project-id ${project} --kind decision --title Test "--help" > /dev/null && cat run.log`,
        `fleetfrog-cli record --project-id ${project} --kind decision --title Test > /dev/null "--help" && cat run.log`,
        "grep -A7 'fleetfrog-cli record --project-id' run.log",
        `fleetfrog-cli record --project-id ${project} --help >/dev/null && cat run.log`,
      ]) {
        yield* append(cmd, output, randomUUID());
        assert.deepEqual(
          (yield* read).map((r) => r.source),
          [null, null],
        );
      }

      const cmd = `cd /tmp && "/a b/fleetfrog-cli" record --project-id ${project} --kind result --title "Revision seven fits"
      NODE_NO_WARNINGS=1 fleetfrog-cli record --project-id ${project} --kind decision --title "Revision seven fits"`;

      yield* append(cmd, "Output:\n" + output, key.session);
      assert.deepEqual(
        (yield* read).map((r) => r.source?.session),
        [key.session, key.session],
      );
    }),
  ),
);

test(
  "a CLI call can use a continued line or an executable variable",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position } = yield* setup;
      const pieces = [header];

      const commands = [
        "# save the decision\nfleetfrog-cli record " +
          "\\\n" +
          ` --project-id ${project} --kind result --title "Revision seven fits"`,
        "fleetfrog-cli record " +
          "\\\n" +
          ` --project-id ${project} --kind result --title "Revision seven fits"`,
        `node "$CLI" record --project-id ${project} --kind result --title "Revision seven fits"`,
        'node "${CLI}" record --project-id "$project" --kind result --title "Revision seven fits"',
        `fleetfrog-cli record --title "Revision seven fits; keep it" --project-id ${project} --kind result`,
        `fleetfrog-cli record --title "The --help flag works" --project-id ${project} --kind result`,
      ];

      for (const cmd of commands) {
        const call = randomUUID();
        const receipt = yield* editor.client("Record", result(project));
        const ids = JSON.stringify({ projectId: project, commandId: receipt.commandId });
        pieces.push(
          line({
            ...common,
            kind: "call",
            call,
            name: "exec_command",
            body: JSON.stringify({ cmd }),
          }),
          line({ ...common, kind: "result", call, body: ids + "\n" + JSON.stringify(receipt) }),
        );
      }

      yield* history.append(machineId, { ...key, position, pieces, target: pieces.length });
      const records = yield* reader.client("ReadRecords", { projectId: project });
      assert.deepEqual(
        records.map((r) => r.source?.session),
        commands.map(() => key.session),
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
