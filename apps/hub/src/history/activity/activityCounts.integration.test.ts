import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { operations } from "@fleetfrog/client-tools/operations";
import { HistoryTool, NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hubSessionId } from "../recordingId.ts";
import { common, header, line, origin, setup } from "../testHistory.ts";

import type { HistoryOrigin } from "@fleetfrog/protocol/agent/history";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type {
  CallsRead,
  FailedCallsRead,
  TurnsRead,
} from "@fleetfrog/protocol/domain/activityReport";
import type { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";

const month = { from: "2026-06-01", to: "2026-06-30", timeZone: "UTC", limit: 10 } as const;
const minute = (at: number) => `2026-06-10T10:${String(at).padStart(2, "0")}:00.000Z`;

const said = (kind: "user" | "assistant", at: number, body = "Fill the pond.") =>
  line({ ...common, at: minute(at), kind, body });

const ran = (call: string, command: string, at: string | null, output = "Done", name = "Bash") => [
  line({
    ...common,
    at,
    model: "heron",
    kind: "call",
    call,
    name,
    body: JSON.stringify({ command, description: "Check before git push" }),
  }),
  line({ ...common, at, kind: "result", call, body: output }),
];

const countCalls = (client: Client, read: Partial<CallsRead> = {}) =>
  client("Activity", { count: "calls", by: "program", order: "failed", ...month, ...read }).pipe(
    Effect.map((report) => {
      assert(report.count === "calls");

      return report;
    }),
  );

const listFailures = (client: Client, read: Partial<FailedCallsRead> = {}) =>
  client("FailedCalls", { ...month, ...read });

const countTurns = (client: Client, read: Partial<TurnsRead> = {}) =>
  client("Activity", { count: "turns", by: "agent", ...month, ...read }).pipe(
    Effect.map((report) => {
      assert(report.count === "turns");

      return report;
    }),
  );

interface Recording {
  readonly tool?: HistoryTool;
  readonly native?: string;
  readonly events: readonly string[];
  readonly rows?: readonly SessionActivity[];
  readonly place?: Partial<typeof HistoryOrigin.Encoded>;
}

const countedHub = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position, callPreparer } = hub;

  const upload = Effect.fnUntraced(function* ({
    tool = "claude-code",
    native = randomUUID(),
    events,
    rows,
    place,
  }: Recording) {
    const recording = { ...key, tool, session: native };
    const pieces = [header, ...events];

    const saved = yield* history.append(machineId, {
      ...recording,
      position,
      target: pieces.length,
      pieces,
      origin: { ...origin, ...place },
    });

    assert(saved._tag === "Position");

    if (rows) {
      const described = yield* history.activity(machineId, {
        ...recording,
        transcript: saved.position,
        rows,
      });

      assert.equal(described._tag, "Position");
    }

    return {
      native,
      recording,
      position: saved.position,
      session: hubSessionId(tool, { session: NativeSessionId.make(native), subagent: null }),
    };
  });

  const inDatabase = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    effect.pipe(Effect.provide(hub.database));

  return { ...hub, upload, inDatabase, prepare: callPreparer.prepareStale };
});

const failed = (key: string, event: number) =>
  ({ kind: "tool", key, event, outcome: "failed", exitCode: 1 }) as const;

test(
  "calls count by how they ended, a rate leaves out unknown outcomes, and no command appears in the answer",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      const { session } = yield* upload({
        events: [
          said("user", 0),
          ...ran("one", "cd /home/carol && pnpm test --token hunter2", minute(1)),
          ...ran("two", "cd /home/carol && pnpm test --token hunter2", minute(2)),
          ...ran("three", "cd /home/carol && pnpm test --token hunter2", minute(3)),
          ...ran("four", "git push", minute(4)),
          ...ran("five", "cargo build", minute(5)),
          ...ran("six", "/home/carol/acme-payroll", minute(6)),
          ...ran("seven", "pnpm build", minute(7)),
        ],
        rows: [
          failed("one", 2),
          failed("two", 4),
          { kind: "tool", key: "four", event: 8, outcome: "denied" },
          { kind: "tool", key: "five", event: 10, outcome: "timed-out" },
          { kind: "tool", key: "seven", event: 14, background: true },
        ],
      });

      yield* upload({ events: ran("elsewhere", "pnpm test", minute(8)) });
      yield* prepare;

      const report = yield* countCalls(reader.client);

      const none = { failed: 0, timedOut: 0, denied: 0, cancelled: 0, unknown: 0, repeated: 0 };

      assert.deepEqual(report.total, {
        ...none,
        calls: 8,
        failed: 2,
        timedOut: 1,
        denied: 1,
        unknown: 2,
        repeated: 2,
        failureRate: 0.5,
      });
      assert.deepEqual(report.groups[0], {
        ...none,
        id: "pnpm test",
        calls: 4,
        failed: 2,
        unknown: 1,
        repeated: 2,
        failureRate: 0.6667,
        example: { session, from: 4, numbering: 0 },
      });
      assert.deepEqual(
        new Set(report.groups.map(({ id }) => id)),
        new Set(["pnpm test", "pnpm build", "git push", "cargo build", "other"]),
      );

      const page = yield* reader.client("Session", { session, from: 4, limit: 1 });
      assert.match(page.events, [{ event: { call: "two" }, failure: { outcome: "failed" } }]);

      const answer = JSON.stringify(report);

      for (const secret of ["carol", "hunter2", "acme"]) {
        assert.notContains(answer, secret);
      }
    }),
  ),
);

test(
  "failed calls are listed newest first, with what they ran, how they ended and what came back",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;
      const command = 'pnpm test "pump house"';
      const longCommand = `${"pnpm build && ".repeat(20)}${command}${" && pnpm lint".repeat(20)}`;
      const flood = `Starting\n${"drip ".repeat(400)}\nThe pump stopped`;

      const { session } = yield* upload({
        events: [
          said("user", 0),
          ...ran("one", longCommand, minute(1), flood),
          ...ran("two", "pnpm build", minute(2)),
          ...ran("three", "git push", minute(3), "Permission denied"),
          ...ran("four", "cargo build", minute(4), "No answer").map((event, index) =>
            index === 0 ? event : event.replace(minute(4), "2026-06-10T10:04:20.000Z"),
          ),
        ],
        rows: [
          failed("one", 2),
          { kind: "tool", key: "three", event: 6, outcome: "denied" },
          { kind: "tool", key: "four", event: 8, outcome: "timed-out", error: "NO_ANSWER" },
        ],
      });

      const unprepared = yield* listFailures(reader.client);
      assert.deepEqual(unprepared, { calls: [], reasons: [], before: null, uncounted: 1 });
      const outline = reader.client("Outline", { session });
      const beforePreparation = (yield* outline).activityVersion;
      yield* prepare;
      assert.notEqual((yield* outline).activityVersion, beforePreparation);

      const newest = yield* listFailures(reader.client, { limit: 2 });
      assert.match(newest.calls, [
        {
          session,
          ordinal: 8,
          tool: "Bash",
          programs: ["cargo build"],
          outcome: "timed-out",
          error: "NO_ANSWER",
          durationMs: 20_000,
        },
        {
          ordinal: 6,
          at: minute(3),
          input: "git push",
          outcome: "denied",
          exitCode: null,
          error: null,
          output: "Permission denied",
        },
      ]);
      const conversation = yield* reader.client("Session", { session, from: 8, limit: 1 });
      assert.match(conversation.events, [
        { event: { call: "four" }, failure: { outcome: "timed-out", durationMs: 20_000 } },
      ]);
      assert(newest.before);

      const rest = yield* listFailures(reader.client, { limit: 2, before: newest.before });
      assert.match(rest, {
        calls: [{ ordinal: 2, input: longCommand.slice(0, 160), exitCode: 1 }],
        before: null,
        uncounted: 0,
      });

      const output = rest.calls[0]?.output;
      assert(output);
      assert.match(output, /^Starting\n[^]*\n…\n[^]*The pump stopped$/);
      assert.lessThan(output.length, 700);

      const only = (read: Partial<FailedCallsRead>) =>
        listFailures(reader.client, read).pipe(
          Effect.map(({ calls }) => calls.map(({ ordinal }) => ordinal)),
        );

      assert.deepEqual(yield* only({ outcome: "denied" }), [6]);
      assert.deepEqual(yield* only({ program: "pnpm" }), [2]);
      assert.deepEqual(yield* only({ text: "GIT push" }), [6]);
      assert.deepEqual(yield* only({ text: command }), [2]);

      const { calls } = yield* listFailures(reader.client, { text: "PUMP house" });
      const start = longCommand.indexOf("pump house") - 80;
      assert.equal(calls[0]?.input, longCommand.slice(start, start + 170));
      assert.deepEqual(yield* only({ text: "Permission" }), []);
      assert.deepEqual(yield* only({ to: "2026-06-09" }), []);
    }),
  ),
);

test(
  "a long Codex script's failure is explained by the end of what the failed command printed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      const script = (...commands: readonly object[]) =>
        ["Script completed", "Output:", ...commands.map((command) => JSON.stringify(command))].join(
          "\n",
        );

      const output = script(
        { exit_code: 0, output: "Permission denied\n".repeat(20) },
        { exit_code: 1, output: `${"pond ".repeat(180)}\nTypeError: the valve is undefined\n` },
        { exit_code: 0, output: "ok ".repeat(350) },
      );

      yield* upload({
        events: [said("user", 0), ...ran("one", "node pond.js", minute(1), output)],
        rows: [failed("one", 2)],
      });

      yield* prepare;

      const { calls } = yield* listFailures(reader.client, {});
      assert.match(calls, [{ reason: "script-error" }]);
    }),
  ),
);

test(
  "failures are counted by why they happened, with the newest example of each",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      const { session } = yield* upload({
        events: [
          said("user", 0),
          ...ran("one", "pnpn test", minute(1), "zsh: command not found: pnpn"),
          ...ran("two", "cargo-nope", minute(2), "zsh: command not found: cargo-nope"),
          ...ran("three", "git push", minute(3), "The person said no"),
          ...ran("four", "./pump", minute(4), "The pump stopped"),
          ...ran("five", "git status", minute(5)),
        ],
        rows: [
          failed("one", 2),
          failed("two", 4),
          { kind: "tool", key: "three", event: 6, outcome: "denied" },
          failed("four", 8),
        ],
      });

      yield* prepare;

      const { calls, reasons } = yield* listFailures(reader.client, { limit: 1 });
      assert.match(calls, [{ ordinal: 8, reason: null }]);
      assert.deepEqual(reasons, [
        {
          reason: "missing-command",
          calls: 2,
          example: {
            session,
            numbering: 0,
            ordinal: 4,
            tool: "Bash",
            input: "cargo-nope",
            output: "zsh: command not found: cargo-nope",
          },
        },
        {
          reason: "refused",
          calls: 1,
          example: {
            session,
            numbering: 0,
            ordinal: 6,
            tool: "Bash",
            input: "git push",
            output: "The person said no",
          },
        },
        {
          reason: null,
          calls: 1,
          example: {
            session,
            numbering: 0,
            ordinal: 8,
            tool: "Bash",
            input: "./pump",
            output: "The pump stopped",
          },
        },
      ]);

      const missing = yield* listFailures(reader.client, { reason: "missing-command" });
      assert.deepEqual(
        missing.calls.map(({ ordinal }) => ordinal),
        [4, 2],
      );
      assert.equal(missing.reasons, undefined);

      const { total, groups } = yield* countCalls(reader.client, { by: "reason", order: "calls" });
      assert.match(total, { calls: 4, failed: 3, denied: 1, failureRate: null });
      assert.match(groups, [
        { id: "missing-command", calls: 2, failureRate: null, example: { session, from: 4 } },
        { calls: 1 },
        { calls: 1 },
      ]);
      assert.deepEqual(
        new Set(groups.map(({ id }) => id)),
        new Set(["missing-command", "refused", null]),
      );
    }),
  ),
);

test(
  "a command that ran several programs counts once in the total and once under each program",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      yield* upload({
        events: [
          ...ran("one", "git add . && pnpm test; git push", minute(1)),
          ...ran("two", "git push && git push --tags", minute(2)),
          ...ran("three", "pnpm test", minute(3)),
          ...ran("four", "/pond/valve.md", minute(4), "Done", "Read"),
        ],
        rows: [failed("one", 1), failed("two", 3)],
      });
      yield* prepare;

      const counted = (read: Partial<CallsRead>) =>
        countCalls(reader.client, read).pipe(
          Effect.map(({ total, groups }) => ({
            total: total.calls,
            groups: groups.map(({ id, calls }) => [id, calls]),
          })),
        );

      assert.deepEqual(yield* counted({}), {
        total: 4,
        groups: [
          ["git push", 2],
          ["pnpm test", 2],
          ["git add", 1],
        ],
      });
      assert.deepEqual(yield* counted({ program: "git" }), {
        total: 2,
        groups: [
          ["git push", 2],
          ["git add", 1],
        ],
      });
      assert.deepEqual(yield* counted({ program: "git add" }), {
        total: 1,
        groups: [["git add", 1]],
      });

      const { groups } = yield* countCalls(reader.client, { by: "tool", split: "program" });
      assert.match(groups, [
        {
          id: "Bash",
          calls: 3,
          parts: [
            { id: "git push", calls: 2 },
            { id: "pnpm test", calls: 2 },
            { id: "git add", calls: 1 },
          ],
        },
        { id: "Read", calls: 1, parts: [] },
      ]);

      const { calls } = yield* listFailures(reader.client, { program: "git add" });
      assert.match(calls, [{ ordinal: 1, programs: ["git add", "pnpm test", "git push"] }]);
    }),
  ),
);

test(
  "groups split again, narrow to one model or program, and say how many were left out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      yield* upload({
        events: [
          ...ran("one", "pnpm test", "2026-06-05T10:00:00.000Z"),
          ...ran("two", "pnpm test", "2026-06-10T10:00:00.000Z"),
          ...ran("three", "git push", "2026-06-11T10:00:00.000Z"),
        ],
        rows: [failed("one", 1)],
      });
      yield* prepare;

      const { groups, more } = yield* countCalls(reader.client, { split: "week", limit: 1 });
      assert.equal(more, 1);
      assert.match(groups, [
        {
          id: "pnpm test",
          parts: [
            { id: "2026-06-01", calls: 1, failureRate: 1 },
            { id: "2026-06-08", calls: 1, failureRate: 0 },
          ],
          more: 0,
        },
      ]);

      const only = { program: "git", model: "heron", by: "tool" } as const;
      assert.match(yield* countCalls(reader.client, only), { total: { calls: 1 } });
      assert.match(yield* countCalls(reader.client, { ...only, model: "wren" }), {
        total: { calls: 0, failureRate: null },
        groups: [],
      });
    }),
  ),
);

test(
  "a day starts at midnight in the reader's time zone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      const times = [
        "2026-06-09T18:29:59.000Z",
        "2026-06-09T18:30:00.000Z",
        "2026-06-10T18:30:00.000Z",
      ];

      yield* upload({ events: times.flatMap((at, index) => ran(`call-${index}`, "ls", at)) });
      yield* prepare;

      const day = {
        from: "2026-06-10",
        to: "2026-06-10",
        timeZone: "Asia/Kolkata",
        by: "day",
      } as const;

      assert.match(yield* countCalls(reader.client, day), {
        total: { calls: 1 },
        groups: [{ id: "2026-06-10", calls: 1 }],
      });

      const bothMidnights = ["2025-11-02T04:30:00.000Z", "2025-11-02T05:30:00.000Z"];
      yield* upload({ events: bothMidnights.flatMap((at) => ran(at, "ls", at)) });
      yield* prepare;

      const clocksGoBack = { from: "2025-11-02", to: "2025-11-02", timeZone: "America/Havana" };
      assert.match(yield* countCalls(reader.client, clocksGoBack), { total: { calls: 2 } });
    }),
  ),
);

for (const tool of [
  "claude-code",
  "pi",
  "opencode",
  "kimi-code",
  "antigravity",
  "zcode",
] as const) {
  test(
    `a forked ${tool} session's copied calls count once, and only a client that can read the original learns they are copies`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* countedHub;
        const { upload, prepare, reader, editor, create, owner, rpc, project, inDatabase } = hub;
        const elsewhere = randomUUID();
        yield* create(elsewhere, editor.client, "remote:example.test/elsewhere");

        const shared = [said("user", 0), ...ran("one", "pnpm test", minute(1))];
        const rows = [failed("one", 2)];
        const original = yield* upload({ tool, events: shared, rows });

        const fork = yield* upload({
          tool,
          events: [...shared, ...ran("two", "pnpm test", minute(2))],
          rows,
          place: { forkedFrom: original.native },
        });

        const first = randomUUID();

        const renamed = (events: readonly string[]) =>
          events.map((text) => text.replaceAll('"Bash"', '"exec_command"'));

        yield* upload({
          tool: "codex",
          native: first,
          events: renamed(ran("codex-one", "ls", minute(3))),
        });
        yield* upload({
          tool: "codex",
          events: renamed(ran("codex-one", "ls", minute(9))),
          place: { forkedFrom: first },
        });
        yield* prepare;

        assert.match(yield* countCalls(reader.client), {
          total: { calls: 3, failed: 1 },
          groups: [
            { id: "pnpm test", calls: 2, example: { session: original.session } },
            { id: "ls", calls: 1 },
          ],
        });
        assert.match((yield* listFailures(reader.client, { agent: tool })).calls, [
          { session: original.session, agent: tool, ordinal: 2, project },
        ]);

        yield* inDatabase(
          SqlClient.SqlClient.use(
            (sql) => sql`update history_sessions set project=${elsewhere}
            where session=${original.session}`,
          ),
        );

        const selected = { project, agent: tool };

        assert.match(yield* countCalls(reader.client, selected), {
          total: { calls: 1, failed: 0 },
        });
        assert.deepEqual((yield* listFailures(reader.client, selected)).calls, []);

        const narrow = { _tag: "Update", id: reader.id, label: "Planner", historyRead: true };
        assert.equal(
          (yield* rpc(owner, { ...narrow, revision: 2, projects: [project] })).outcome,
          "Success",
        );

        const restricted = yield* countCalls(reader.client);
        assert.match(restricted, {
          total: { calls: 3, failed: 1 },
          groups: [{ id: "pnpm test", example: { session: fork.session } }, { id: "ls" }],
          uncounted: 0,
        });
        assert.equal(
          (yield* Effect.flip(countCalls(reader.client, { project: elsewhere })))._tag,
          "Denied",
        );
        assert.match((yield* listFailures(reader.client)).calls, [
          { session: fork.session, ordinal: 2, project },
        ]);
        assert.equal(
          (yield* Effect.flip(listFailures(reader.client, { project: elsewhere })))._tag,
          "Denied",
        );
        assert.equal(
          (yield* Effect.flip(countTurns(reader.client, { project: elsewhere })))._tag,
          "Denied",
        );
      }),
    ),
  );
}

test(
  "a Codex copy across local midnight leaves program counts, failure examples and tool comparisons unchanged",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;
      const day = { from: "2026-06-11", to: "2026-06-11", timeZone: "Australia/Brisbane" };

      const record = (at: string) =>
        upload({
          tool: "codex",
          events: ran("shared", "pnpm test", at),
          rows: [failed("shared", 1)],
        });

      const reports = Effect.gen(function* () {
        yield* prepare;

        const { current, previous } = yield* reader.client("Insights", {
          ...day,
          section: "tools",
        });

        return {
          programs: yield* countCalls(reader.client, { ...day, split: "day" }),
          month: yield* countCalls(reader.client),
          failures: yield* listFailures(reader.client, day),
          examples: yield* listFailures(reader.client),
          tools: previous.tools,
          current: current.tools,
        };
      });

      const original = yield* record("2026-06-10T13:59:00.000Z");
      const before = yield* reports;
      assert.match(before, {
        month: { groups: [{ id: "pnpm test", calls: 1 }] },
        examples: { calls: [{ session: original.session }] },
        tools: [{ count: 1, failed: 1 }],
        current: [],
      });

      yield* record("2026-06-10T14:01:00.000Z");
      assert.deepEqual(yield* reports, before);
    }),
  ),
);

test(
  "a readable Codex original outside the period hides its copies only for outcomes it matches",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, editor, create, owner, rpc, project } = yield* countedHub;
      const other = randomUUID();
      yield* create(other, editor.client, "remote:example.test/other");
      const earlier = "2026-05-31T22:00:00.000Z";

      const events = (at: string) => [
        line({ ...common, kind: "user", at, body: "Check the pond." }),
        ...ran("both", "pnpm test", at),
        ...ran("changed", "git status", at),
      ];

      yield* upload({
        tool: "codex",
        events: events(earlier),
        place: { repository: { _tag: "Remote", host: "example.test", path: "other" } },
        rows: [
          { kind: "turn", key: "turn", at: earlier, event: 1, outcome: "finished" },
          failed("both", 2),
          { kind: "tool", key: "changed", event: 4, outcome: "ok" },
        ],
      });

      const copy = yield* upload({
        tool: "codex",
        events: events(minute(1)),
        rows: [
          { kind: "turn", key: "turn", at: minute(1), event: 1, outcome: "failed" },
          failed("both", 2),
          failed("changed", 4),
        ],
      });

      yield* prepare;
      assert.equal((yield* countCalls(reader.client, { project })).total.calls, 0);
      assert.equal((yield* countTurns(reader.client, { project })).total.turns, 0);
      assert.match((yield* listFailures(reader.client, { project })).calls, [
        { session: copy.session, ordinal: 4 },
      ]);
      assert.equal((yield* countCalls(reader.client, { by: "reason", project })).total.calls, 1);

      const update = {
        _tag: "Update",
        id: reader.id,
        label: "Reports",
        historyRead: true,
        projects: [project],
        revision: 2,
      } as const;

      assert.equal((yield* rpc(owner, update)).outcome, "Success");
      assert.match(yield* countCalls(reader.client), { total: { calls: 2, failed: 2 } });
      assert.match(yield* countTurns(reader.client), { total: { turns: 1, failed: 1 } });
      assert.match((yield* listFailures(reader.client)).calls, [
        { session: copy.session, ordinal: 4 },
        { session: copy.session, ordinal: 2 },
      ]);
    }),
  ),
);

test(
  "a session moved from a project a client can't read stays out of its counts, and so does one it loses access to",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* countedHub;

      const { upload, prepare, reader, editor, create, owner, rpc, project, setSessionAccess } =
        hub;

      const hidden = randomUUID();
      yield* create(hidden, editor.client, "remote:example.test/hidden");

      const { session } = yield* upload({
        events: [said("user", 0), ...ran("one", "pnpm test", minute(1)), said("assistant", 2)],
        rows: [
          failed("one", 2),
          { kind: "turn", key: "turn", at: minute(0), event: 1, outcome: "finished" },
        ],
        place: { repository: { _tag: "Remote", host: "example.test", path: "hidden" } },
      });

      yield* upload({ events: ran("two", "git status", minute(3)), rows: [] });
      yield* prepare;

      assert.equal((yield* countCalls(reader.client)).total.calls, 2);

      const change = { _tag: "Update", id: reader.id, label: "Planner", historyRead: true };

      const select = (revision: number, projects: readonly string[]) =>
        rpc(owner, { ...change, revision, projects }).pipe(
          Effect.tap(({ outcome }) => Effect.sync(() => assert.equal(outcome, "Success"))),
        );

      const isLeftOut = Effect.gen(function* () {
        assert.match(yield* countCalls(reader.client), {
          total: { calls: 1, failed: 0 },
          groups: [{ id: "git status" }],
          more: 0,
          uncounted: 0,
        });
        assert.match(yield* countTurns(reader.client), {
          total: { turns: 0, compactions: { conversations: 1 } },
          more: 0,
          uncounted: 0,
        });
      });

      yield* select(2, [project]);
      yield* isLeftOut;

      const move = { _tag: "Move", session, from: hidden, project };
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      yield* isLeftOut;

      yield* select(3, [project, hidden]);
      assert.match(yield* countCalls(reader.client), { total: { calls: 2, failed: 1 } });
      assert.match(yield* countTurns(reader.client), { total: { turns: 1 } });

      yield* setSessionAccess(owner, reader.id, false);
      assert.equal((yield* Effect.flip(countCalls(reader.client)))._tag, "Denied");
    }),
  ),
);

test(
  "deleting a session removes its calls at once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, owner, rpc, inDatabase } = yield* countedHub;
      const events = [said("user", 0), ...ran("one", "pnpm test", minute(1))];
      const original = yield* upload({ events, rows: [failed("one", 2)] });
      yield* prepare;

      const stored = inDatabase(
        SqlClient.SqlClient.use((sql) => sql`select 1 from history_tool_calls`),
      );

      assert.equal((yield* stored).length, 1);

      const purge = { _tag: "Purge", session: original.session, otherCopies: 0 };
      assert.equal((yield* rpc(owner, purge)).outcome, "Success");
      assert.deepEqual(yield* stored, []);

      const report = yield* countCalls(reader.client);
      assert.match(report, { total: { calls: 0 }, groups: [], uncounted: 0 });
    }),
  ),
);

test(
  "a prepared call kept during a reread is not also counted as missing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, history, machineId } = yield* countedHub;
      const events = [said("user", 0), ...ran("one", "pnpm test", minute(1))];
      const { recording, position } = yield* upload({ events, rows: [] });
      yield* prepare;
      yield* history.activity(machineId, {
        ...recording,
        transcript: position,
        events: 1,
        chain: "b".repeat(32),
        rows: [{ kind: "settings", key: "start", version: "2" }],
      });
      assert.match(yield* countCalls(reader.client), { total: { calls: 1 }, uncounted: 0 });
    }),
  ),
);

test(
  "a session that changed is left out and reported until its calls are prepared again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, history, machineId, inDatabase } = yield* countedHub;
      const events = [said("user", 0), ...ran("one", "pnpm test", minute(1))];
      const { recording, position, session } = yield* upload({ events, rows: [] });
      yield* prepare;
      assert.match(yield* countCalls(reader.client), {
        total: { calls: 1, failed: 0, unknown: 0 },
      });

      const change = (statement: string) =>
        inDatabase(SqlClient.SqlClient.use((sql) => sql.unsafe(statement)));

      yield* change(
        "alter table history_tool_calls add constraint blocked check(outcome<>'failed') not valid",
      );
      yield* history.activity(machineId, {
        ...recording,
        transcript: position,
        from: { reader: 2, events: 0, rows: 0, chain: "" },
        chain: "b".repeat(32),
        rows: [failed("one", 2)],
      });
      assert.equal((yield* Effect.flip(prepare))._tag, "SqlError");
      assert.match(yield* countCalls(reader.client), { total: { calls: 0 }, uncounted: 1 });

      yield* change("alter table history_tool_calls drop constraint blocked");
      yield* prepare;
      assert.match(yield* countCalls(reader.client), {
        total: { calls: 1, failed: 1 },
        uncounted: 0,
      });

      const again = yield* history.append(machineId, {
        ...recording,
        position: { pieces: 0, chain: "" },
        target: 4,
        pieces: [header, ...ran("other", "git status", minute(4)), said("assistant", 5)],
      });

      assert.equal(again._tag, "Position");
      yield* prepare;
      assert.match(yield* countCalls(reader.client), {
        total: { calls: 1, failed: 0, unknown: 1 },
        groups: [{ id: "git status", example: { session, from: 1 } }],
      });
    }),
  ),
);

test(
  "calls from sessions that reuse the same IDs all count",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      for (const at of [1, 2]) {
        yield* upload({
          tool: "grok-build",
          events: [said("user", 0), ...ran("grok:0", "ls", null).slice(0, 1)],
          rows: [
            { ...failed("grok:0", 2), until: "2026-06-11T10:00:00.000Z" },
            { kind: "turn", key: "1", at: minute(at), outcome: "failed" },
          ],
        });
      }

      yield* upload({ tool: "grok-build", events: ran("grok:0", "ls", null).slice(0, 1) });
      yield* prepare;

      assert.match(yield* countCalls(reader.client, { by: "day" }), {
        total: { calls: 2, failed: 2 },
        groups: [{ id: "2026-06-11" }],
      });
      assert.match(yield* countTurns(reader.client), {
        total: { turns: 2, failed: 2, compactions: null },
        uncounted: 1,
      });
    }),
  ),
);

test(
  "a compaction shows how the turn that carried on after it ended, and says when that isn't known",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader } = yield* countedHub;

      const turn = (key: string, at: number, event: number, outcome: "finished" | "interrupted") =>
        ({ kind: "turn", key, at: minute(at), event, outcome }) as const;

      const compaction = (key: string, at: number, event: number) =>
        ({ kind: "compaction", key, at: minute(at), event, trigger: "automatic" }) as const;

      const events = [
        said("user", 0),
        said("assistant", 1),
        said("user", 2, "This session continues an earlier one"),
        said("assistant", 3),
        said("user", 4, "This session continues an earlier one"),
        said("user", 5, "Drain the pond."),
        said("assistant", 6),
      ];

      const compactions = [compaction("during", 2, 3), compaction("between", 4, 5)];

      const original = yield* upload({
        events,
        rows: [
          turn("first", 0, 1, "interrupted"),
          turn("second", 5, 6, "finished"),
          ...compactions,
        ],
      });

      yield* upload({
        events: [
          ...events,
          said("user", 7, "Fill it again."),
          said("assistant", 8),
          said("user", 9, "This session continues an earlier one"),
        ],
        rows: [...compactions, turn("third", 7, 8, "finished"), compaction("last", 9, 10)],
        place: { forkedFrom: original.native },
      });

      const answer = {
        turns: 3,
        finished: 2,
        interrupted: 1,
        compactions: {
          count: 3,
          automatic: 3,
          conversations: 2,
          compacted: 2,
          next: { finished: 1, interrupted: 1, none: 1, unknown: 0 },
        },
      };

      assert.match(yield* countTurns(reader.client), {
        total: answer,
        groups: [{ id: "claude-code" }],
      });
      assert.match(yield* countTurns(reader.client, { by: "day" }), {
        groups: [{ id: "2026-06-10", ...answer }],
      });
    }),
  ),
);

test(
  "the turn after a compaction can fail at once, be unfinished or carry on in a copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader } = yield* countedHub;

      const compacted = [
        said("user", 0),
        said("assistant", 1),
        said("user", 3, "This session continues an earlier one"),
      ];

      const before = {
        kind: "turn",
        key: "before",
        at: minute(0),
        until: minute(1),
        event: 1,
        outcome: "finished",
      } as const;

      const compaction = (key: string, second: number) =>
        ({
          kind: "compaction",
          key,
          at: minute(3).replace("00.000", `0${second}.000`),
          trigger: "requested",
        }) as const;

      const nextTurn = {
        kind: "turn",
        key: "next",
        at: minute(4),
        until: minute(5),
        event: 4,
      } as const;

      yield* upload({
        events: [...compacted, said("user", 4)],
        rows: [
          before,
          { ...compaction("failing", 1), event: 3 },
          { ...nextTurn, outcome: "failed" },
        ],
      });
      yield* upload({
        events: [...compacted, said("user", 4), said("assistant", 5)],
        rows: [before, { ...compaction("unfinished", 2), event: 3 }],
      });
      yield* upload({ events: compacted, rows: [compaction("unplaced", 3)] });
      yield* upload({
        events: [...compacted, said("user", 4)],
        rows: [before, { ...compaction("unanswered", 4), event: 3 }],
      });
      yield* upload({
        events: [...compacted, said("assistant", 3), said("user", 4), said("assistant", 5)],
        rows: [
          before,
          { ...compaction("unrecorded", 5), event: 3 },
          { ...nextTurn, event: 5, outcome: "finished" },
        ],
      });

      for (const [key, second, ending] of [
        ["copied", 6, []],
        ["copied-while-answering", 7, [said("user", 4)]],
      ] as const) {
        const original = yield* upload({
          events: [...compacted, ...ending],
          rows: [before, { ...compaction(key, second), event: 3 }],
        });

        yield* upload({
          events: [...compacted, said("user", 4), said("assistant", 5)],
          rows: [
            { ...compaction(`${key}-again`, second), event: 3 },
            { ...nextTurn, outcome: "finished" },
          ],
          place: { forkedFrom: original.native },
        });
      }

      assert.match(yield* countTurns(reader.client), {
        total: {
          compactions: {
            count: 7,
            next: { finished: 2, interrupted: 0, failed: 1, unknown: 4, none: 0 },
          },
        },
      });
    }),
  ),
);

const callsInTwoSessions = {
  codex: { sameTime: 1, laterTime: 1 },
  "claude-code": { sameTime: 1, laterTime: 2 },
  pi: { sameTime: 1, laterTime: 2 },
  opencode: { sameTime: 1, laterTime: 2 },
  "kimi-code": { sameTime: 1, laterTime: 2 },
  antigravity: { sameTime: 1, laterTime: 2 },
  zcode: { sameTime: 1, laterTime: 2 },
  deepseek: { sameTime: 2, laterTime: 2 },
  "grok-build": { sameTime: 2, laterTime: 2 },
} satisfies Record<HistoryTool, { sameTime: number; laterTime: number }>;

test(
  "two sessions with the same call ID share one call only when their agent copies calls between sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* countedHub;

      for (const tool of HistoryTool.literals) {
        yield* upload({ tool, events: ran("copied", "ls", minute(1)) });
        yield* upload({ tool, events: ran("copied", "ls", minute(1)) });
        yield* upload({ tool, events: ran("reused", "pwd", minute(2)) });
        yield* upload({ tool, events: ran("reused", "pwd", minute(5)) });
      }

      yield* prepare;

      for (const tool of HistoryTool.literals) {
        const { groups } = yield* countCalls(reader.client, { agent: tool });
        const { sameTime, laterTime } = callsInTwoSessions[tool];

        assert.deepEqual(
          new Map(groups.map(({ id, calls }) => [id, calls])),
          new Map([
            ["ls", sameTime],
            ["pwd", laterTime],
          ]),
          tool,
        );
      }
    }),
  ),
);

test(
  "a copied call matches the original that an earlier version of the hub prepared",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, inDatabase } = yield* countedHub;

      const storedEarlier = {
        codex: "b2222213-255f-b537-4d2e-d795b1b47963",
        "claude-code": "6e72a75d-6803-e98b-aa66-e7a4a6485b39",
      } as const;

      for (const tool of ["codex", "claude-code"] as const) {
        const events = ran("one", "ls", minute(1));
        const { session } = yield* upload({ tool, events });
        yield* prepare;

        yield* inDatabase(
          SqlClient.SqlClient.use(
            (sql) => sql`update history_tool_calls set identity=${storedEarlier[tool]}::uuid
            where session=${session}`,
          ),
        );

        yield* upload({ tool, events });
        yield* prepare;

        assert.match(yield* countCalls(reader.client, { agent: tool }), { total: { calls: 1 } });
      }
    }),
  ),
);

test(
  "a client learns how a compaction carried on only from copies it can read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader, editor, create, owner, rpc, project } = yield* countedHub;
      const hidden = randomUUID();
      yield* create(hidden, editor.client, "remote:example.test/hidden");

      const events = [
        said("user", 0),
        said("assistant", 1),
        said("user", 3, "This session continues an earlier one"),
      ];

      const compaction = { kind: "compaction", at: minute(3), event: 3 } as const;
      const original = yield* upload({ events, rows: [{ ...compaction, key: "compacted" }] });

      yield* upload({
        events: [...events, said("user", 4), said("assistant", 5)],
        rows: [
          { ...compaction, key: "compacted-again" },
          { kind: "turn", key: "next", at: minute(4), event: 4, outcome: "finished" },
        ],
        place: {
          forkedFrom: original.native,
          repository: { _tag: "Remote", host: "example.test", path: "hidden" },
        },
      });

      assert.match(yield* countTurns(reader.client), {
        total: { compactions: { count: 1, next: { finished: 1, none: 0 } } },
      });
      assert.match(yield* countTurns(reader.client, { project: hidden }), {
        total: { compactions: { count: 0 } },
      });

      const narrow = { _tag: "Update", id: reader.id, label: "Planner", historyRead: true };
      const change = { ...narrow, revision: 2, projects: [project] };
      assert.equal((yield* rpc(owner, change)).outcome, "Success");

      assert.match(yield* countTurns(reader.client), {
        total: { turns: 0, compactions: { count: 1, next: { finished: 0, none: 1 } } },
      });
    }),
  ),
);

test(
  "a later Codex copy can explain a compaction in a previous period without counting it again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader } = yield* countedHub;
      const earlier = "2026-05-31T23:00:00.000Z";
      const compaction = { kind: "compaction", key: "shared", event: 1 } as const;

      const original = yield* upload({
        tool: "codex",
        events: [line({ ...common, kind: "user", at: earlier, body: "Continue." })],
        rows: [{ ...compaction, at: earlier }],
      });

      yield* upload({
        tool: "codex",
        events: [said("user", 1), said("user", 2), said("assistant", 3)],
        rows: [
          { ...compaction, at: minute(1) },
          { kind: "turn", key: "after", event: 2, at: minute(2), outcome: "finished" },
        ],
        place: { forkedFrom: original.native },
      });

      assert.match(yield* countTurns(reader.client, { from: "2026-05-31", to: "2026-05-31" }), {
        total: { compactions: { count: 1, next: { finished: 1 } } },
      });
      assert.match(yield* countTurns(reader.client), {
        total: { turns: 1, compactions: { count: 0 } },
      });
    }),
  ),
);

test(
  "a Codex turn copied without its start counts once, on the day it first ended",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader } = yield* countedHub;

      const recording = (day: number) => {
        const ended = `2026-06-${day}T10:00:00.000Z`;

        return {
          tool: "codex",
          events: [
            said("user", 0),
            line({ ...common, at: ended, kind: "assistant", body: "The pond leaks." }),
          ],
          rows: [{ kind: "turn", key: "turn", until: ended, outcome: "failed" }],
        } as const;
      };

      const original = yield* upload(recording(11));
      yield* upload({ ...recording(13), place: { forkedFrom: original.native } });

      const { total, groups } = yield* countTurns(reader.client, { by: "day" });
      assert.equal(total.turns, 1);
      assert.match(
        groups.filter(({ turns }) => turns > 0),
        [{ id: "2026-06-11", failed: 1 }],
      );
      assert.match(yield* countTurns(reader.client, { from: "2026-06-13" }), {
        total: { turns: 0 },
      });
    }),
  ),
);

test(
  "an example's link still opens its call after the session's steps were renumbered",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, database } = yield* countedHub;

      const { session } = yield* upload({
        events: ran("one", "git push", minute(1)),
        rows: [failed("one", 1), { kind: "turn", key: "first", event: 1, outcome: "failed" }],
      });

      yield* prepare;

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sessions set moves='[[{"from":1,"by":1}]]' where session=${session}`,
      ).pipe(Effect.provide(database));

      const activity = operations.find(({ name }) => name === "insights-show");
      assert(activity);

      const answer = (input: Partial<Pick<CallsRead, "by" | "split"> | Pick<TurnsRead, "count">>) =>
        activity
          .run(
            { from: month.from, to: month.to, timeZone: month.timeZone, ...input },
            Effect.succeed({ client: reader.client, origin: "https://hub.test" }),
          )
          .pipe(Effect.map(({ value }) => value));

      const example = {
        session,
        from: 1,
        link: `https://hub.test/sessions/${session}?at=1&numbering=1&offset=0`,
      };

      assert.match(yield* answer({ by: "program", split: "agent" }), {
        groups: [{ id: "git push", example, parts: [{ id: "claude-code", example }] }],
      });
      assert.match(yield* answer({ count: "turns" }), { groups: [{ failed: 1, example }] });
    }),
  ),
);

test(
  "a period in which a conversation only ran tools still has an example",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, reader } = yield* countedHub;
      const { session } = yield* upload({ events: ran("one", "ls", minute(1)), rows: [] });

      assert.match(yield* countTurns(reader.client, { by: "day" }), {
        groups: [{ id: "2026-06-10", turns: 0, example: { session, from: 0 } }],
      });
    }),
  ),
);

test(
  "a project search links to the latest successful command for a matching task",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, project } = yield* countedHub;

      const { session } = yield* upload({
        events: [
          said("user", 0, "Check the pond filter"),
          ...ran("one", "pnpm install", minute(1)),
          ...ran("two", "pnpm test filter", minute(2)),
          ...ran("three", "pnpm test all", minute(3)),
          ...ran("four", "pnpm start", minute(4)),
          said("user", 5, "Deploy the update"),
          ...ran("five", "pnpm deploy", minute(6), "Updated pond filter"),
        ],
        rows: [
          failed("three", 6),
          { kind: "tool", key: "four", event: 8, background: true, outcome: "ok" },
        ],
      });

      yield* upload({
        events: [
          said("user", 7, "Check the pond filter"),
          ...ran("unknown", "pnpm lint", minute(8)),
        ],
      });
      yield* upload({
        events: [
          said("user", 9, "Check the pond filter"),
          ...ran("elsewhere", "pnpm build", minute(10)),
        ],
        rows: [],
        place: { repository: null, folder: null },
      });
      yield* prepare;
      const text = "pond filter";
      const found = yield* reader.client("LastSuccessfulCommand", { projects: [project], text });
      assert.match(found, { session, ordinal: 4, summary: "pnpm test filter" });
      assert.equal(yield* reader.client("LastSuccessfulCommand", { text }), null);
      assert.deepEqual(
        yield* reader.client("LastSuccessfulCommand", {
          projects: [project],
          text: "filter pond",
          words: true,
        }),
        found,
      );
      assert.equal(
        yield* reader.client("LastSuccessfulCommand", {
          projects: [project],
          text: "Updated pond",
        }),
        null,
      );
    }),
  ),
);

test(
  "a Codex fork with new timestamps cannot make an old command the latest",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, project } = yield* countedHub;

      const shared = (at: number) => [
        said("user", at - 1, "Check the pond filter"),
        ...ran("one", "ls", minute(at), "Done", "exec_command"),
      ];

      const original = yield* upload({
        tool: "codex",
        events: [...shared(3), ...ran("two", "pnpm test", minute(6), "Done", "exec_command")],
        rows: [],
      });

      yield* upload({
        tool: "codex",
        events: shared(9),
        place: { forkedFrom: original.native },
        rows: [],
      });

      const recent = yield* upload({
        tool: "codex",
        events: [
          said("user", 4, "Check the pond filter"),
          ...ran("three", "pwd", minute(5), "Done", "exec_command"),
        ],
        rows: [],
      });

      yield* prepare;

      const found = yield* reader.client("LastSuccessfulCommand", {
        projects: [project],
        text: "pond filter",
      });

      assert.match(found, { session: original.session, ordinal: 4, summary: "pnpm test" });

      const filtered = yield* reader.client("LastSuccessfulCommand", {
        projects: [project],
        text: "pond filter",
        from: minute(4),
      });

      assert.match(filtered, { session: recent.session, summary: "pwd" });
    }),
  ),
);

test(
  "a fork can supply the result missing from an earlier command",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader, project } = yield* countedHub;
      const prompt = said("user", 1, "Check the pond filter");
      const command = ran("one", "pnpm test", minute(2), "Done", "exec_command");

      const original = yield* upload({
        tool: "codex",
        events: [prompt, ...command.slice(0, 1)],
        rows: [],
      });

      const fork = yield* upload({
        tool: "codex",
        events: [prompt, ...ran("one", "pnpm test", minute(3), "Done", "exec_command")],
        place: { forkedFrom: original.native },
        rows: [],
      });

      yield* prepare;

      const found = yield* reader.client("LastSuccessfulCommand", {
        projects: [project],
        text: "pond filter",
      });

      assert.match(found, { session: fork.session, summary: "pnpm test" });
    }),
  ),
);
