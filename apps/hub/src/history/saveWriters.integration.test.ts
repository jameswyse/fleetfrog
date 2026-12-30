import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { markWritersIn } from "./saveWriters.ts";
import { common, line } from "./testHistory.ts";
import { recording, title } from "./testSaves.ts";

import type { Schema } from "effect";

const program = (text: string) =>
  JSON.stringify({
    code: `const saved = await tools.fleetfrog["projects-record"]({ kind: "result", title: ${JSON.stringify(text)} });\nreturn saved.status;`,
  });

const script = (fields: Schema.JsonObject) =>
  JSON.stringify({
    file_path: "/tmp/save.py",
    content: `CODE = "return await tools.fleetfrog['library-save']({save, ...fields})"\nsave(${JSON.stringify(fields)})\nprint("done")`,
  });

const shell = (text: string) =>
  JSON.stringify({
    command: `executor call record '${JSON.stringify({ title: text }).replaceAll("'", `'\\''`)}' > saved.json`,
  });

test(
  "a save can match two sessions in a batch but only within each session's time and event bounds",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const save = randomUUID();
      const first = SessionId.make(randomUUID());
      const second = SessionId.make(randomUUID());
      const earlier = SessionId.make(randomUUID());
      const later = SessionId.make(randomUUID());
      const at = "2026-01-02T00:00:00Z";

      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${owner},'owner@example.test','Owner','admin',${at})`;
      yield* sql`insert into projects(owner,project_id,saved) values (${owner},'project','{}')`;
      yield* sql`insert into project_records
        (owner,project_id,command_id,series,record_id,recorded_by,recorded_at,kind,title)
        values (${owner},'project',gen_random_uuid(),${save},${save},gen_random_uuid(),${at},'result',${title})`;
      yield* sql`insert into history_sessions(owner,session,started_at,active_at,events) values
        (${owner},${first},${at},${at},2),
        (${owner},${second},${at},${at},1),
        (${owner},${earlier},'2026-01-01','2026-01-01',2),
        (${owner},${later},'2026-01-03','2026-01-03',2)`;
      yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
        select owner,session,n,'call',${program(title)},${JSON.stringify({ at })}
        from history_sessions cross join generate_series(0,1) n where owner=${owner}`;

      yield* markWritersIn(owner, [
        { session: first, read: 1 },
        { session: earlier, read: 0 },
        { session: second, read: 0 },
        { session: later, read: 0 },
      ]);

      assert.deepEqual(
        yield* sql`select session,ordinal,record_receipts from history_events
          where record_receipts is not null order by ordinal`,
        [
          { session: second, ordinal: 0, record_receipts: [`written:${save}`] },
          { session: first, ordinal: 1, record_receipts: [`written:${save}`] },
        ],
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);

for (const [writer, body] of [
  ["a program", program(title)],
  ["a shell command", shell(title)],
] as const) {
  test(
    `a record saved by ${writer} that hides the receipt links to its session`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { start, called, upload, record, sources } = yield* recording;
        yield* record();
        assert.deepEqual(yield* sources, [null]);
        const session = yield* upload([start, called(0, body)]);
        assert.deepEqual(yield* sources, [session]);
      }),
    ),
  );
}

for (const [text, written] of [
  [title, title],
  ["Builds need $HOME set", String.raw`Builds need \$HOME set`],
] as const) {
  test(
    `a file holding ${written}, uploaded before the save, links once the record exists`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { start, called, upload, record, settle, sources } = yield* recording;
        const file = JSON.stringify({ file_path: "/tmp/lid.sh", content: `title="${written}"` });
        const session = yield* upload([start, called(-8, file, "Write")]);
        yield* settle;
        yield* record({ title: text });
        assert.deepEqual(yield* sources, [session]);
      }),
    ),
  );
}

test(
  "a link found from the text opens the last call that wrote it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, record, settle, reader, project } = yield* recording;
      yield* record();

      const calls = [
        called(-8, script({ title }), "Write"),
        called(0, program(title)),
        called(0, program("Another title")),
      ];

      const from = reader
        .client("ReadRecords", { projectId: project })
        .pipe(Effect.map(([saved]) => [saved?.source?.from, saved?.source?.numbering]));

      const native = randomUUID();
      yield* upload([start, ...calls], { native });
      yield* settle;
      assert.deepEqual(yield* from, [2, 0]);

      yield* upload([start, line({ ...common, kind: "user", body: "Wait" }), ...calls], { native });
      yield* settle;
      assert.deepEqual(yield* from, [3, 1]);
    }),
  ),
);

test(
  "text that isn't a tool call from shortly before the save proves nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { at, start, called, upload, record, sources, url, owner, project } = yield* recording;
      yield* record();
      yield* upload([start, called(-15, program(title)), called(5, program(title))]);
      yield* upload([
        start,
        line({ ...common, at: at(0), kind: "assistant", body: title }),
        line({ ...common, at: at(0), kind: "result", call: "one", body: title }),
        called(0, program(title.replace("60", "70"))),
        line({ ...common, kind: "call", call: "two", name: "Bash", body: program(title) }),
      ]);
      assert.deepEqual(yield* sources, [null]);

      yield* record({ title: "It fits" });
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const own = "Print the lid with four walls";
      yield* dashboard("Record", {
        projectId: project,
        commandId: randomUUID(),
        kind: "decision",
        title: own,
      });
      yield* upload([start, called(0, program("It fits")), called(0, program(own))]);
      assert.deepEqual(yield* sources, [null, null, null]);
    }),
  ),
);

test(
  "a second session that wrote the title removes the link, and a receipt settles it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, record, sources } = yield* recording;
      const receipt = yield* record();
      const told = yield* upload([start, called(-2, program(title), "delegate_task")]);
      assert.deepEqual(yield* sources, [told]);
      const native = randomUUID();
      const saving = [start, called(0, program(title))];
      yield* upload(saving, { native });
      assert.deepEqual(yield* sources, [null]);
      const shown = line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) });
      const session = yield* upload([...saving, shown], { native });
      assert.deepEqual(yield* sources, [session]);
    }),
  ),
);

test(
  "copies of a conversation count once and link the one that came first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { at, start, called, upload, record, sources } = yield* recording;
      const native = randomUUID();
      const copy = randomUUID();
      const reply = line({ ...common, at: at(-50), kind: "assistant", body: "Hello" });
      const first = yield* upload([start, reply], { native });
      yield* upload([start, reply], { native: copy, forkedFrom: native });
      yield* record();
      const saving = [start, reply, called(0, program(title))];
      yield* upload(saving, { native });
      yield* upload([...saving, line({ ...common, kind: "user", body: "Go on" })], {
        native: copy,
        forkedFrom: native,
      });
      assert.deepEqual(yield* sources, [first]);
      yield* upload(saving, { forkedFrom: native });
      assert.deepEqual(yield* sources, [first]);
    }),
  ),
);

test(
  "a receipt only a later fork holds leaves the record unlinked, whoever else wrote the title",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, record, sources } = yield* recording;
      const receipt = yield* record();
      yield* upload([start, called(-2, program(title), "delegate_task")]);
      const shown = line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) });
      yield* upload([start, called(0, program(title)), shown], { forkedFrom: randomUUID() });
      assert.deepEqual(yield* sources, [null]);
    }),
  ),
);

test(
  "a link found from a title follows access, a new upload and a purge",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, record, sources, editor, project, rpc, owner } =
        yield* recording;

      yield* record();
      const native = randomUUID();
      const pieces = [start, called(0, program(title))];
      const session = yield* upload(pieces, { native });
      assert.deepEqual(yield* sources, [session]);
      assert.match(yield* editor.client("ReadRecords", { projectId: project }), [{ source: null }]);

      yield* upload([...pieces, called(1, "ls")], { native });
      assert.deepEqual(yield* sources, [session]);
      yield* upload([start, called(1, "ls"), called(2, "pwd")], { native });
      assert.deepEqual(yield* sources, [null]);
      yield* upload([...pieces, called(1, "ls"), called(2, "pwd")], { native });
      assert.deepEqual(yield* sources, [session]);

      const purge: Schema.JsonObject = { _tag: "Purge", session, otherCopies: 0 };
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.deepEqual(yield* sources, [null]);
    }),
  ),
);

test(
  "a problem links to the session that reported it, and a repeat to the one that repeated it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, settle, editor, reader, project } = yield* recording;
      const problem = { projectId: project, title: "The slicer script fails without a spool" };
      const workaround = "Load any spool before running slice.sh.\nIt reads the material from it.";

      const { recordId } = yield* editor.client("ReportProblem", {
        ...problem,
        commandId: randomUUID(),
      });

      const reported = yield* upload([start, called(0, program(problem.title))]);

      const linkedTo = Effect.andThen(
        settle,
        reader.client("ReadProblems", { projectId: project }),
      );

      assert.match(yield* linkedTo, [{ source: { session: reported } }]);

      yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        problem: recordId,
        workaround,
      });

      const repeated = yield* upload([start, called(0, program(workaround))]);
      assert.match(yield* linkedTo, [{ reports: 2, source: { session: repeated } }]);

      yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        problem: recordId,
      });

      yield* upload([start, called(-1, JSON.stringify({ problem: recordId }), "problems-list")]);
      const again = JSON.stringify({ code: `problems_report({ problem: "${recordId}" })` });
      const third = yield* upload([start, called(0, again)]);
      assert.match(yield* linkedTo, [{ reports: 3, source: { session: third } }]);
    }),
  ),
);

test(
  "a script that hides its receipts links a new Library item by title and a new version by item",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, settle, dashboard, save } = yield* recording;
      const drawing = { title: "Drawing of the pump's lid", project: null };
      const { item } = yield* save({ "lid.md": "One" }, { to: { _tag: "New", ...drawing } });
      const made = yield* upload([start, called(-4, script(drawing), "Write")]);

      const versions = Effect.andThen(settle, dashboard("LibraryItem", { item })).pipe(
        Effect.map((found) => found.versions.map(({ source }) => source?.session ?? null)),
      );

      assert.deepEqual(yield* versions, [made]);
      yield* dashboard("EditLibraryItem", { item, title: "Lid drawing" });

      yield* save({ "lid.md": "Two" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
      yield* upload([start, called(-1, JSON.stringify({ item, version: 1 }), "library-show")]);
      assert.deepEqual(yield* versions, [null, made]);
      const changed = yield* upload([start, called(-4, script({ item, expectedVersion: 1 }))]);
      assert.deepEqual(yield* versions, [changed, made]);

      yield* save({ "lid.md": "Three" }, { to: { _tag: "Version", item, expectedVersion: 2 } });
      assert.deepEqual(yield* versions, [null, changed, made]);
      const command = `save(item="${item}", expected_version=latest)`;
      const third = yield* upload([start, called(0, JSON.stringify({ command }))]);
      assert.deepEqual(yield* versions, [third, null, made]);
    }),
  ),
);

test(
  "the owner's open pages hear when the session that saved a record is found",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, openPage, sql, start, called, upload, record, settle } = yield* recording;
      const receipt = yield* record();
      yield* upload([start, called(-2, program(title))]);
      yield* settle;
      const page = yield* openPage(owner);

      const shown = line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) });

      yield* page.hears("saves", upload([start, shown]));

      yield* page.hears(
        "saves",
        sql.withTransaction(
          sql`update history_events set record_receipts=null`.pipe(
            Effect.andThen(sql`update project_records set writer_searched=false`),
          ),
        ),
      );
    }),
  ),
);

for (const [source, name, scripted] of [
  ["a direct MCP call", "mcp__fleetfrog__problems-report", false],
  ["an earlier MCP call", "mcp__fleetfrog__report-problem", false],
  ["an Executor script", "exec", true],
] as const) {
  test(
    `a repeat without a receipt links to ${source} but a list call does not`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { start, called, upload, settle, editor, reader, project } = yield* recording;

        const { recordId } = yield* editor.client("ReportProblem", {
          projectId: project,
          commandId: randomUUID(),
          title: "The build needs a local fixture",
        });

        const input = { problem: recordId };
        yield* editor.client("ReportProblem", {
          projectId: project,
          commandId: randomUUID(),
          ...input,
        });

        const linked = Effect.andThen(
          settle,
          reader.client("ReadProblems", { projectId: project }),
        );

        yield* upload([start, called(-2, JSON.stringify(input), "mcp__fleetfrog__problems-list")]);
        assert.match(yield* linked, [{ source: null }]);

        const body = scripted
          ? { code: `tools.fleetfrog["problems-report"](${JSON.stringify(input)})` }
          : input;

        const session = yield* upload([start, called(0, JSON.stringify(body), name)]);
        assert.match(yield* linked, [{ reports: 2, source: { session } }]);
      }),
    ),
  );
}

test(
  "a prefixed display or read does not claim the session that archived an item",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, called, upload, settle, editor, dashboard, save } = yield* recording;
      const { item } = yield* save({ "lid.md": "Drawing" });
      yield* editor.client("ArchiveLibraryItem", { item });
      const found = Effect.andThen(settle, dashboard("LibraryItem", { item }));
      const input = JSON.stringify({ item });
      yield* upload([
        start,
        called(-3, input, "fleetfrog.library-display"),
        called(-2, input, "mcp__fleetfrog__library-show"),
      ]);
      assert.match(yield* found, { archived: { source: null } });
      const session = yield* upload([start, called(0, input, "mcp__fleetfrog__library-archive")]);
      assert.match(yield* found, { archived: { source: { session } } });
    }),
  ),
);
