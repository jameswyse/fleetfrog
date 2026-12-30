import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { common, header, line, setup } from "../history/testHistory.ts";

const newProblem = (projectId: string, title = "The seed script needs a running database") => ({
  projectId,
  commandId: randomUUID(),
  title,
  workaround: "Start the database first.",
});

const again = (projectId: string, problem: string) => ({
  projectId,
  commandId: randomUUID(),
  problem,
});

test(
  "simultaneous reports all count, a retry doesn't, and the most reported problem comes first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project } = yield* setup;
      const first = { ...newProblem(project), cost: "Two failed runs" };
      const { recordId: problem } = yield* editor.client("ReportProblem", first);
      yield* editor.client("ReportProblem", newProblem(project, "The deploy guide is out of date"));

      yield* Effect.forEach(
        Array.from({ length: 4 }, () => again(project, problem)),
        (report) =>
          Effect.all([
            editor.client("ReportProblem", report),
            editor.client("ReportProblem", report),
          ]),
        { concurrency: "unbounded" },
      );

      assert.match(yield* editor.client("ReportProblem", first), {
        recordId: problem,
        status: "Unchanged",
      });

      const latest = {
        ...again(project, problem),
        description: "Fails at startup.",
        workaround: "Run the start script first.",
      };

      const { recordId } = yield* editor.client("ReportProblem", latest);
      yield* editor.client("ReportProblem", again(project, recordId));

      assert.match(yield* reader.client("ReadProblems", { projectId: project }), [
        {
          problemId: problem,
          title: first.title,
          description: latest.description,
          workaround: latest.workaround,
          cost: first.cost,
          status: "open",
          cameBack: false,
          reports: 7,
          reportedBy: editor.id,
          closing: null,
        },
        { title: "The deploy guide is out of date", reports: 1 },
      ]);

      for (const changed of [
        { ...first, title: "Another title" },
        { ...latest, workaround: "Something else" },
        { ...latest, description: "Different detail" },
        again(project, randomUUID()),
      ]) {
        assert.equal(
          (yield* Effect.flip(editor.client("ReportProblem", changed)))._tag,
          "Conflict",
        );
      }
    }),
  ),
);

test(
  "a repeat reopens a fixed problem but only counts towards a dismissed one, undo restores it, and the audit log has each change",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, owner, url, database } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const { recordId: problem } = yield* editor.client("ReportProblem", newProblem(project));
      const read = dashboard("ReadProblems", { projectId: project });

      const close = (as: "fixed" | "dismissed") => ({
        projectId: project,
        commandId: randomUUID(),
        problem,
        as,
      });

      const fix = { ...close("fixed"), note: "The script starts the database itself." };
      const fixed = yield* editor.client("CloseProblem", fix);
      const closing = { recordId: fixed.recordId, note: fix.note, closedBy: editor.id };
      assert.match(yield* read, [{ status: "fixed", cameBack: false, closing }]);
      assert.equal(
        (yield* Effect.flip(dashboard("CloseProblem", close("dismissed"))))._tag,
        "Conflict",
      );

      yield* editor.client("ReportProblem", again(project, problem));
      assert.match(yield* read, [{ status: "open", cameBack: true, reports: 2, closing: null }]);
      const staleUndo = dashboard("DeleteRecord", { projectId: project, recordId: fixed.recordId });
      assert.equal((yield* Effect.flip(staleUndo))._tag, "Conflict");
      assert.equal((yield* editor.client("CloseProblem", fix)).status, "Unchanged");
      assert.match(yield* read, [{ status: "open", cameBack: true }]);

      const { recordId } = yield* dashboard("CloseProblem", close("dismissed"));
      yield* editor.client("ReportProblem", again(project, problem));
      assert.match(yield* read, [
        {
          status: "dismissed",
          cameBack: true,
          reports: 3,
          closing: { recordId, note: null, closedBy: null },
        },
      ]);
      assert.equal(
        (yield* Effect.flip(editor.client("CloseProblem", close("fixed"))))._tag,
        "Conflict",
      );

      yield* dashboard("DeleteRecord", { projectId: project, recordId });
      assert.match(yield* read, [{ status: "open", cameBack: true, reports: 3, closing: null }]);

      const deletion = { projectId: project, recordId: problem };
      yield* dashboard("DeleteRecord", deletion);
      yield* dashboard("DeleteRecord", deletion);

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const entries = yield* recordedEntries(sql, ["Projects"]);
      assert.deepEqual(
        entries.slice(-7).map(({ detail, by }) => [detail?.change, by?.viaClient ?? false]),
        [
          ["ProblemReported", true],
          ["ProblemFixed", true],
          ["ProblemReported", true],
          ["ProblemDismissed", false],
          ["ProblemReported", true],
          ["ProblemReopened", false],
          ["ProblemDeleted", false],
        ],
      );
      assert.notContains(JSON.stringify(entries), "seed script");
    }),
  ),
);

test(
  "only editors report and mark as fixed, only the owner dismisses or deletes, and grants limit projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, owner, grant, create, signIn, url, database } = yield* setup;
      const other = randomUUID();
      yield* create(other);

      const { client: limited } = yield* grant(owner, "read", [project]);

      const { recordId: problem } = yield* editor.client("ReportProblem", newProblem(project));
      const elsewhere = yield* editor.client("ReportProblem", newProblem(other));
      const stranger = yield* makeClient({ url, headers: { cookie: yield* signIn("other") } });
      const close = { projectId: project, commandId: randomUUID(), problem } as const;
      const target = { projectId: project, recordId: problem };

      const refusals = [
        Effect.flip(reader.client("ReportProblem", again(project, problem))),
        Effect.flip(reader.client("CloseProblem", { ...close, as: "fixed" })),
        Effect.flip(editor.client("CloseProblem", { ...close, as: "dismissed" })),
        Effect.flip(editor.client("DeleteRecord", target)),
        Effect.flip(limited("ReadProblems", { projectId: other })),
        Effect.flip(limited("RankedProblems", { projectId: other, limit: 1, status: "fixed" })),
        Effect.flip(stranger("ReadProblems", { projectId: project })),
        Effect.flip(stranger("ReportProblem", again(project, problem))),
        Effect.flip(stranger("CloseProblem", { ...close, as: "dismissed" })),
      ];

      for (const refusal of refusals) {
        assert.equal((yield* refusal)._tag, "Denied");
      }

      assert.match(yield* limited("ReadProblems", { projectId: project }), [
        { problemId: problem, reports: 1 },
      ]);

      assert.match(yield* limited("RankedProblems", { limit: 1 }), {
        problems: [{ problemId: problem, projectId: project, reports: 1 }],
        more: 0,
      });
      assert.equal((yield* editor.client("RankedProblems", { limit: 1 })).more, 1);
      assert.deepEqual(yield* stranger("RankedProblems", { limit: 1 }), { problems: [], more: 0 });

      for (const crossed of [
        editor.client("ReportProblem", again(project, elsewhere.recordId)),
        editor.client("CloseProblem", { ...close, problem: elsewhere.recordId, as: "fixed" }),
      ]) {
        assert.equal((yield* Effect.flip(crossed))._tag, "Conflict");
      }

      const { recordId: decision } = yield* editor.client("Record", {
        projectId: project,
        commandId: randomUUID(),
        kind: "decision",
        title: "Keep the seed data small",
      });

      yield* editor.client("ReportProblem", again(project, problem));
      assert.deepEqual(
        (yield* reader.client("ReadRecords", { projectId: project, earlier: true })).map(
          (record) => record.recordId,
        ),
        [decision],
      );
      assert.equal(
        (yield* Effect.flip(editor.client("ReportProblem", again(project, decision))))._tag,
        "Conflict",
      );

      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      yield* dashboard("DeleteRecord", target);
      assert.deepEqual(yield* reader.client("ReadProblems", { projectId: project }), []);
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      assert.deepEqual(
        yield* sql`select title,workaround from project_records where project_id=${project} order by sequence`,
        [
          { title: null, workaround: null },
          { title: "Keep the seed data small", workaround: null },
          { title: null, workaround: null },
        ],
      );
      assert.equal(
        (yield* Effect.flip(editor.client("ReportProblem", again(project, problem))))._tag,
        "Conflict",
      );
    }),
  ),
);

test(
  "a problem links to the newest session that reported it, for readers of that session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, history, machineId, key, position, grant, owner } =
        yield* setup;

      const first = yield* editor.client("ReportProblem", newProblem(project));
      const second = yield* editor.client("ReportProblem", again(project, first.recordId));
      yield* editor.client("ReportProblem", again(project, first.recordId));
      const read = reader.client("ReadProblems", { projectId: project });
      assert.match(yield* read, [{ source: null }]);

      const originalSession = randomUUID();

      for (const [session, receipt] of [
        [key.session, first],
        [originalSession, second],
      ] as const) {
        const pieces = [
          header,
          line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) }),
        ];

        yield* history.append(machineId, {
          ...key,
          session,
          position,
          pieces,
          target: pieces.length,
        });
        assert.match(yield* read, [{ source: { session, earlierReport: true } }]);
      }

      const another = yield* grant(owner, "edit");
      const duplicate = yield* another.client("ReportProblem", newProblem(project, "Seed failed"));
      const session = randomUUID();

      const pieces = [
        header,
        line({ ...common, kind: "result", call: "two", body: JSON.stringify(duplicate) }),
      ];

      yield* history.append(machineId, {
        ...key,
        session,
        position,
        pieces,
        target: pieces.length,
      });

      yield* editor.client("MergeProblems", {
        projectId: project,
        problem: duplicate.recordId,
        into: first.recordId,
      });

      const expected = {
        reportedBy: another.id,
        source: { session },
        kept: { reportedBy: editor.id, source: { session: originalSession, earlierReport: true } },
        merged: [{ reportedBy: another.id, source: { session } }],
      };

      assert.match(yield* read, [expected]);
      assert.match(yield* reader.client("RankedProblems", { limit: 1 }), { problems: [expected] });
      assert.match(yield* editor.client("ReadProblems", { projectId: project }), [
        { source: null, kept: { source: null }, merged: [{ source: null }] },
      ]);
    }),
  ),
);

test(
  "an edit from the owner changes what everyone reads without counting as a report, and only the owner can retitle",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, owner, url, database } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const read = reader.client("ReadProblems", { projectId: project });
      const { recordId: problem } = yield* editor.client("ReportProblem", newProblem(project));

      const fix = () =>
        editor.client("CloseProblem", {
          projectId: project,
          commandId: randomUUID(),
          problem,
          as: "fixed",
        });

      const { recordId: closing } = yield* fix();
      const [before] = yield* read;
      assert(before);

      const wording = {
        title: "The seed script fails without a database",
        workaround: "Run the start script first.",
      };

      const edit = { ...again(project, problem), ...wording };
      assert.equal((yield* Effect.flip(editor.client("ReportProblem", edit)))._tag, "Denied");
      yield* dashboard("ReportProblem", edit);
      assert.equal((yield* dashboard("ReportProblem", edit)).status, "Unchanged");
      assert.deepEqual(yield* read, [{ ...before, ...wording }]);

      yield* dashboard("DeleteRecord", { projectId: project, recordId: closing });
      assert.match(yield* read, [{ ...wording, status: "open", cameBack: false, closing: null }]);
      yield* fix();

      const theirs = "Wait for the port to open.";
      yield* editor.client("ReportProblem", { ...again(project, problem), workaround: theirs });
      assert.match(yield* read, [
        {
          title: wording.title,
          workaround: theirs,
          reports: 2,
          status: "open",
          cameBack: true,
          reportedBy: editor.id,
        },
      ]);

      const own = yield* dashboard(
        "ReportProblem",
        newProblem(project, "The guide is out of date"),
      );

      assert.match(
        (yield* read).find(({ problemId }) => problemId === own.recordId),
        { reports: 1, reportedBy: null, status: "open" },
      );

      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      assert.deepEqual(
        (yield* recordedEntries(sql, ["Projects"])).slice(-7).map(({ detail }) => detail?.change),
        [
          "ProblemReported",
          "ProblemFixed",
          "ProblemEdited",
          "ProblemReopened",
          "ProblemFixed",
          "ProblemReported",
          "ProblemReported",
        ],
      );
    }),
  ),
);

test(
  "a problem can be reported without a workaround, gains one from a later report, and loses it only when the owner removes it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project, owner, url } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const title = "The seed script fails";

      const workaround = reader
        .client("ReadProblems", { projectId: project })
        .pipe(Effect.map((problems) => problems.map((problem) => problem.workaround)));

      const { recordId: problem } = yield* editor.client("ReportProblem", {
        projectId: project,
        commandId: randomUUID(),
        title,
      });

      assert.deepEqual(yield* workaround, [null]);
      const found = "Start the database first.";
      yield* editor.client("ReportProblem", { ...again(project, problem), workaround: found });
      yield* editor.client("ReportProblem", again(project, problem));
      yield* dashboard("CloseProblem", { ...again(project, problem), as: "dismissed" });
      assert.deepEqual(yield* workaround, [found]);
      yield* dashboard("ReportProblem", { ...again(project, problem), title });
      assert.deepEqual(yield* workaround, [null]);
    }),
  ),
);

test(
  "open problems are counted for each of the owner's projects, and only for the owner",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, owner, url } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const other = randomUUID();
      yield* dashboard("Create", { projectId: other, commandId: randomUUID(), name: "Workshop" });

      yield* editor.client("ReportProblem", newProblem(project));
      const fixed = yield* editor.client("ReportProblem", newProblem(project, "The guide lies"));
      yield* editor.client("CloseProblem", { ...again(project, fixed.recordId), as: "fixed" });
      yield* dashboard("ReportProblem", newProblem(other, "The saw is blunt"));
      yield* dashboard("ReportProblem", newProblem(other, "The lamp flickers"));

      assert.deepEqual(
        new Map((yield* dashboard("OpenProblems", {})).map((row) => [row.projectId, row.problems])),
        new Map([
          [project, 1],
          [other, 2],
        ]),
      );
      assert.equal((yield* Effect.flip(editor.client("OpenProblems", {})))._tag, "Denied");
    }),
  ),
);

test(
  "merging keeps the chosen problem, both histories and old report IDs, and can be undone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project: projectId, owner, url } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const duplicate = { ...newProblem(projectId), description: "Database unavailable" };
      const { recordId: problem } = yield* editor.client("ReportProblem", duplicate);
      const repeat = yield* editor.client("ReportProblem", again(projectId, problem));

      const kept = {
        ...newProblem(projectId, "The seed fails offline"),
        description: "No network",
        workaround: "Run locally.",
      };

      const { recordId: into } = yield* editor.client("ReportProblem", kept);
      const read = reader.client("ReadProblems", { projectId });
      assert.equal((yield* read).length, 2);
      const merge = { projectId, problem, into };
      assert.equal((yield* Effect.flip(reader.client("MergeProblems", merge)))._tag, "Denied");
      yield* editor.client("MergeProblems", merge);
      yield* editor.client("MergeProblems", merge);
      assert.match(yield* read, [
        {
          problemId: into,
          title: kept.title,
          reports: 3,
          description: kept.description,
          workaround: kept.workaround,
          merged: [
            {
              problemId: problem,
              title: duplicate.title,
              reports: 2,
              description: duplicate.description,
              workaround: duplicate.workaround,
            },
          ],
        },
      ]);

      for (const recordId of [problem, into]) {
        assert.equal(
          (yield* Effect.flip(dashboard("DeleteRecord", { projectId, recordId })))._tag,
          "Conflict",
        );
      }

      yield* editor.client("CloseProblem", { ...again(projectId, problem), as: "fixed" });
      assert.match(yield* read, [{ status: "fixed" }]);
      yield* editor.client("ReportProblem", again(projectId, repeat.recordId));
      assert.match(yield* read, [{ reports: 4, status: "open", cameBack: true }]);
      yield* dashboard("SeparateProblem", merge);
      assert.match(yield* read, [
        { problemId: into, reports: 2 },
        { problemId: problem, reports: 2 },
      ]);
    }),
  ),
);

test(
  "only owners can merge closed problems and a second merge keeps every earlier ID working",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, project: projectId, owner, url, create } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });

      const report = (title: string, project = projectId) =>
        editor.client("ReportProblem", newProblem(project, title));

      const { recordId: first } = yield* report("No connection");
      const { recordId: second } = yield* report("Database offline");
      const { recordId: third } = yield* report("Connection refused");
      const other = randomUUID();
      yield* create(other);
      const elsewhere = yield* report("Other project", other);
      const pair = { projectId, problem: first, into: second };

      yield* dashboard("CloseProblem", {
        ...again(projectId, second),
        as: "dismissed",
        note: "Optional database",
      });

      for (const into of [first, second, elsewhere.recordId]) {
        assert.equal(
          (yield* Effect.flip(editor.client("MergeProblems", { ...pair, into })))._tag,
          "Conflict",
        );
      }

      assert.equal(
        (yield* Effect.flip(dashboard("MergeProblems", { ...pair, expectedOpenGroupSize: 1 })))
          ._tag,
        "Conflict",
      );
      yield* dashboard("MergeProblems", pair);
      assert.match(yield* dashboard("ReadProblems", { projectId }), [
        { status: "dismissed", reports: 2 },
        { status: "open", reports: 1 },
      ]);
      assert.equal((yield* Effect.flip(reader.client("SeparateProblem", pair)))._tag, "Denied");
      assert.equal((yield* Effect.flip(editor.client("SeparateProblem", pair)))._tag, "Conflict");
      yield* dashboard("MergeProblems", { projectId, problem: second, into: third });
      yield* editor.client("ReportProblem", again(projectId, first));
      assert.match(yield* dashboard("RankedProblems", { limit: 1 }), {
        problems: [
          {
            problemId: third,
            reports: 4,
            merged: [
              { problemId: second, status: "dismissed", closing: { note: "Optional database" } },
              { problemId: first },
            ],
          },
        ],
      });
      yield* dashboard("DeleteRecord", { projectId, recordId: third, merged: [second, first] });
      assert.deepEqual(yield* dashboard("ReadProblems", { projectId }), []);
    }),
  ),
);

test(
  "filters and sorts problems before the limit, including merged workarounds and closed reports",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        editor: { client },
        database,
        owner,
        url,
        project,
      } = yield* setup;

      const { recordId: first } = yield* client("ReportProblem", newProblem(project));
      yield* client("ReportProblem", again(project, first));

      const { recordId: second } = yield* client(
        "ReportProblem",
        newProblem(project, "Broken import"),
      );

      const { recordId: duplicate } = yield* client("ReportProblem", {
        ...newProblem(project, "CSV fails"),
        description: "The sample size overflows the buffer",
        workaround: "Use 50% samples",
      });

      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const merge = { projectId: project, problem: duplicate, into: first };
      assert.deepEqual(
        yield* dashboard("MergeProblems", { ...merge, expectedOpenGroupSize: 1 }),
        merge,
      );
      assert.equal(
        (yield* Effect.flip(
          dashboard("MergeProblems", {
            projectId: project,
            problem: first,
            into: second,
            expectedOpenGroupSize: 1,
          }),
        ))._tag,
        "Conflict",
      );
      assert.match(yield* client("RankedProblems", { limit: 1, search: "orchard" }), {
        problems: [{ problemId: first }],
        more: 1,
      });
      assert.match(yield* client("RankedProblems", { limit: 1, sort: "least" }), {
        problems: [{ problemId: second }],
        more: 1,
      });
      assert.match(yield* client("RankedProblems", { limit: 1, search: "IMPORT" }), {
        problems: [{ problemId: second }],
        more: 0,
      });
      assert.match(yield* client("RankedProblems", { limit: 1, search: "OVERFLOWS" }), {
        problems: [
          { problemId: first, merged: [{ description: "The sample size overflows the buffer" }] },
        ],
      });
      assert.match(yield* client("RankedProblems", { limit: 1, search: "50%" }), {
        problems: [{ problemId: first, reports: 3 }],
        more: 0,
      });
      yield* client("ReportProblem", again(project, second));
      assert.match(yield* client("RankedProblems", { limit: 1, sort: "latest" }), {
        problems: [{ problemId: second }],
        more: 1,
      });
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      yield* sql`update project_records set recorded_at=recorded_at+interval '1 day' where record_id=${duplicate}`;
      assert.match(yield* client("RankedProblems", { limit: 1, sort: "latest" }), {
        problems: [{ problemId: first }],
        more: 1,
      });
      yield* client("CloseProblem", {
        projectId: project,
        commandId: randomUUID(),
        problem: second,
        as: "fixed",
      });
      assert.match(yield* client("RankedProblems", { limit: 1, status: "fixed" }), {
        problems: [{ problemId: second }],
        more: 0,
      });
      assert.match(
        yield* client("RankedProblems", { limit: 1, projectId: project, status: "open" }),
        { problems: [{ problemId: first }], more: 0 },
      );
    }),
  ),
);

test(
  "the hub checks new and changed titles but accepts an unchanged legacy title when editing the description",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project, owner, url, database } = yield* setup;
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const long = "X".repeat(81);
      assert.equal(
        (yield* Effect.flip(editor.client("ReportProblem", newProblem(project, long))))._tag,
        "Conflict",
      );

      const { recordId: problem } = yield* editor.client(
        "ReportProblem",
        newProblem(project, "x".repeat(80)),
      );

      const title = "Original ".padEnd(240, "x");
      yield* sql`update project_records set title=${title} where record_id=${problem}`;

      const edit = (name: string, description: string | null) =>
        dashboard("ReportProblem", { ...again(project, problem), title: name, description });

      const read = dashboard("ReadProblems", { projectId: project });
      yield* edit(title, "Fails during setup.");
      assert.match(yield* read, [{ title, description: "Fails during setup.", reports: 1 }]);
      assert.equal((yield* Effect.flip(edit(long, null)))._tag, "Conflict");
      yield* editor.client("ReportProblem", {
        ...again(project, problem),
        description: "The first database connection fails.",
      });
      yield* editor.client("CloseProblem", { ...again(project, problem), as: "fixed" });
      assert.match(yield* read, [
        { title, description: "The first database connection fails.", status: "fixed", reports: 2 },
      ]);
      yield* edit("Database unavailable", null);
      assert.match(yield* read, [
        { title: "Database unavailable", description: null, status: "fixed", reports: 2 },
      ]);
    }),
  ),
);

test(
  "only the writer can change an update, and session access applies to its receipt independently of the report",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        editor,
        reader,
        project: projectId,
        grant,
        owner,
        url,
        history,
        machineId,
        key,
        position,
      } = yield* setup;

      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const other = yield* grant(owner, "edit");
      const { recordId: problem } = yield* editor.client("ReportProblem", newProblem(projectId));

      const post = {
        ...again(projectId, problem),
        text: "Check #41 before starting a second fix.",
      };

      const receipt = yield* editor.client("PostProblemUpdate", post);
      const updateId = receipt.recordId;
      const target = { projectId, updateId, version: 1 };
      assert.match(yield* editor.client("PostProblemUpdate", post), {
        recordId: updateId,
        status: "Unchanged",
      });
      assert.equal((yield* Effect.flip(reader.client("PostProblemUpdate", post)))._tag, "Denied");

      const pieces = [
        header,
        line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt) }),
      ];

      yield* history.append(machineId, { ...key, position, pieces, target: pieces.length });

      const read = reader.client("ReadProblems", { projectId });
      assert.match(yield* read, [
        {
          reports: 1,
          source: null,
          updateCount: 1,
          updates: [
            {
              updateId,
              version: 1,
              text: post.text,
              author: editor.id,
              source: { session: key.session },
            },
          ],
        },
      ]);
      assert.match(yield* other.client("ReadProblems", { projectId }), [
        { updates: [{ source: null }] },
      ]);
      const edit = { ...target, text: "Check #42 instead." };

      for (const client of [other.client, dashboard]) {
        assert.equal((yield* Effect.flip(client("EditProblemUpdate", edit)))._tag, "Conflict");
        assert.equal((yield* Effect.flip(client("DeleteProblemUpdate", target)))._tag, "Conflict");
      }

      assert.equal(
        (yield* Effect.flip(dashboard("DeleteRecord", { projectId, recordId: updateId })))._tag,
        "Conflict",
      );
      assert.equal(
        (yield* Effect.flip(dashboard("DeleteRecord", { projectId, recordId: problem })))._tag,
        "Conflict",
      );
      assert.match(yield* editor.client("EditProblemUpdate", edit), { updateId, version: 2 });
      assert.equal(
        (yield* Effect.flip(editor.client("DeleteProblemUpdate", target)))._tag,
        "Conflict",
      );
      assert.match(yield* read, [
        { updates: [{ version: 2, text: edit.text, source: { session: key.session } }] },
      ]);
      yield* editor.client("DeleteProblemUpdate", { ...target, version: 2 });
      assert.match(yield* read, [{ reports: 1, updates: [] }]);
      assert.equal((yield* Effect.flip(editor.client("PostProblemUpdate", post)))._tag, "Conflict");
    }),
  ),
);

test(
  "merging interleaves updates and separating restores them, including after fixing and reopening",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, project: projectId, owner, url } = yield* setup;
      const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
      const { recordId: into } = yield* editor.client("ReportProblem", newProblem(projectId));

      const { recordId: problem } = yield* editor.client(
        "ReportProblem",
        newProblem(projectId, "Seed failed"),
      );

      const post = (id: string, text: string) =>
        dashboard("PostProblemUpdate", { ...again(projectId, id), text });

      const repeat = yield* editor.client("ReportProblem", again(projectId, into));
      yield* post(repeat.recordId, "First");
      assert.match(yield* editor.client("RankedProblems", { limit: 1, problem: repeat.recordId }), {
        problems: [{ problemId: into, updates: [{ text: "First" }] }],
      });
      yield* post(problem, "Second");
      yield* post(into, "Third");
      const pair = { projectId, problem, into };
      yield* dashboard("MergeProblems", pair);
      const fixed = yield* dashboard("CloseProblem", { ...again(projectId, into), as: "fixed" });
      yield* post(problem, "Fourth");

      const updates = ["First", "Second", "Third", "Fourth"].map((text) => ({
        text,
        author: null,
      }));

      const read = dashboard("ReadProblems", { projectId });
      assert.match(yield* read, [{ status: "fixed", reports: 3, updates }]);
      yield* dashboard("DeleteRecord", { projectId, recordId: fixed.recordId });
      assert.match(yield* read, [{ status: "open", reports: 3, updates }]);
      assert.match(yield* editor.client("RankedProblems", { limit: 1 }), {
        problems: [{ updateCount: 4, updates: [{ text: "Fourth" }] }],
      });
      assert.match(yield* editor.client("RankedProblems", { limit: 1, problem }), {
        problems: [{ updates }],
      });
      yield* dashboard("SeparateProblem", pair);
      assert.match(yield* read, [
        { problemId: into, updates: [{ text: "First" }, { text: "Third" }, { text: "Fourth" }] },
        { problemId: problem, updates: [{ text: "Second" }] },
      ]);
    }),
  ),
);
