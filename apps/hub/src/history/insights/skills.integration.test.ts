import { createHash, randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line, origin, setup } from "../testHistory.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

const period = { from: "2026-06-10", to: "2026-06-10", timeZone: "UTC" };

const time = (minute: number) =>
  new Date(Date.parse("2026-06-10T00:00:00Z") + minute * 60000).toISOString();

const model = "orchard";

const load = (call: string, minute: number, body: string, cmd = "cat /skills/prune/SKILL.md") => {
  const step = { ...common, at: time(minute), model, call };

  return [
    line({ ...step, kind: "call", name: "exec_command", body: JSON.stringify({ cmd }) }),
    line({ ...step, kind: "result", body }),
  ];
};

const orchard = Effect.gen(function* () {
  const hub = yield* setup;
  const { key, history, machineId, position, reader } = hub;

  const upload = Effect.fnUntraced(function* (
    tool: HistoryTool,
    events: readonly string[],
    rows: Parameters<typeof history.activity>[1]["rows"] = [],
    forkedFrom: string | null = null,
  ) {
    const recording = { ...key, tool, session: randomUUID() };
    const pieces = [header, ...events];

    const saved = yield* history.append(machineId, {
      ...recording,
      position,
      pieces,
      target: pieces.length,
      origin: { ...origin, forkedFrom },
    });

    assert(saved._tag === "Position");

    const activity = yield* history.activity(machineId, {
      ...recording,
      transcript: saved.position,
      rows,
    });

    assert(activity._tag === "Position");

    return recording.session;
  });

  return {
    ...hub,
    upload,
    prepare: hub.callPreparer.prepareStale,
    read: reader.client("SkillInsights", period),
  };
});

test(
  "the first reload after compaction is distinct from other repeats, even across dates",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader, machineId, project } = yield* orchard;

      const events = [
        ...load("old", -1, "Earlier"),
        ...load(
          "first",
          1,
          "Process exited with code 0\nWall time: 2 seconds\nOutput:\nCut here 🌱",
        ),
        line({ ...common, kind: "gap", at: time(2) }),
        ...load("second", 3, "Cut"),
        ...load("third", 4, "C", "head -c 1 /skills/prune/SKILL.md"),
        ...load("failed", 5, "Denied"),
        ...load("mention", 6, "No", "echo /skills/unused/SKILL.md"),
        ...load("reference", 7, "More", "cat /skills/prune/references/tree.md"),
      ];

      const rows = [
        { kind: "compaction", key: "summary", event: 5 },
        { kind: "tool", key: "failed", event: 10, outcome: "failed" },
      ] as const;

      const original = yield* upload("codex", events, rows);
      yield* upload("codex", events, rows, original);
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "prune",
          loads: 3,
          measured: 3,
          characters: 14,
          average: 14,
          first: 10,
          latest: 3,
          conversations: 1,
          repeats: 3,
          compacted: 1,
          unknown: 0,
          example: { from: 8 },
          sources: [{ agent: "codex", machine: machineId, loads: 3 }],
        },
      ]);
      assert.deepEqual(
        yield* reader.client("SkillInsights", {
          ...period,
          project,
          agent: "codex",
          machine: machineId,
          model,
        }),
        yield* read,
      );
      assert.deepEqual(yield* reader.client("SkillInsights", { ...period, model: null }), []);
      assert.deepEqual(yield* reader.client("SkillInsights", { ...period, project: null }), []);
    }),
  ),
);

test(
  "native launches and setup count once, unknown sizes and compactions stay unknown",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      const invoke = (name: string, call: string, input: string, body: string) => {
        const step = { ...common, call, at: time(5) };

        return [
          line({ ...step, kind: "call", name, body: input }),
          line({ ...step, kind: "result", body }),
        ];
      };

      yield* upload(
        "claude-code",
        invoke("Skill", "one", '{"skill":"prune","args":"pear"}', "Launching skill: prune"),
      );

      const kimi = [
        line({ ...common, kind: "user", at: time(1), body: "/prune the pear tree" }),
        line({
          ...common,
          kind: "developer",
          at: time(1),
          body: 'User activated the skill "prune". Follow the loaded skill instructions.\n\nCut above a bud.',
        }),
      ];

      const original = yield* upload("kimi-code", kimi);
      yield* upload("kimi-code", kimi, [], original);
      yield* upload("deepseek", [
        ...invoke("skill", "two", '{"name":"prune"}', "Cut"),
        ...invoke("skill", "three", '{"name":"prune"}', "Cut"),
      ]);
      yield* prepare;
      const rows = yield* read;
      assert.match(rows, [
        {
          skill: "prune",
          loads: 4,
          conversations: 3,
          repeats: 1,
          compacted: 0,
          unknown: 1,
          characters: 22,
          measured: 3,
          first: null,
        },
      ]);
      assert.notContains(JSON.stringify(rows), "pear");
      assert.notContains(JSON.stringify(rows), "Cut");
    }),
  ),
);

test(
  "copies are chosen within the reader's projects before applying page filters",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read, reader, project, sql, owner, rpc, create, setSessionAccess } =
        yield* orchard;

      const other = randomUUID();
      yield* create(other, undefined, "remote:example.test/other");
      const events = load("copy", 2, "Read");
      const original = yield* upload("codex", events);
      yield* upload("codex", events, [], original);

      const hidden = yield* upload(
        "codex",
        load("private", 3, "Text", "cat /skills/hidden/SKILL.md"),
      );

      yield* prepare;
      yield* sql`update history_sessions set project=${other} where coalesce(source_session,session) in (${original},${hidden})`;
      assert.deepEqual(yield* reader.client("SkillInsights", { ...period, project }), []);
      const filters = yield* reader.client("Insights", { ...period, project, section: "skills" });
      assert.deepEqual(filters.modelChoices, []);
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Update",
          id: reader.id,
          label: "Reports",
          historyRead: true,
          revision: 2,
          projects: [project],
        })).outcome,
        "Success",
      );
      assert.match(yield* read, [{ skill: "prune", loads: 1 }]);
      assert.equal(
        (yield* Effect.flip(reader.client("SkillInsights", { ...period, project: other })))._tag,
        "Denied",
      );
      yield* setSessionAccess(owner, reader.id, false);
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
    }),
  ),
);

test(
  "a shortened result contributes text but never replaces the last full size",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      const pi = (call: string, minute: number, body: string) => {
        const step = { ...common, call, at: time(minute) };

        return [
          line({ ...step, kind: "call", name: "read", body: '{"path":"/skills/prune/SKILL.md"}' }),
          line({ ...step, kind: "result", body }),
        ];
      };

      yield* upload(
        "pi",
        [...pi("one", 1, "Avoid truncated text."), ...pi("two", 2, "Cut.")],
        [{ kind: "tool", key: "two", event: 3, outcome: "ok", shortened: true }],
      );
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "prune",
          loads: 2,
          characters: 25,
          first: 21,
          latest: 21,
          average: null,
          measured: 1,
        },
      ]);
    }),
  ),
);

test(
  "each Kimi activation in one prompt belongs to its turn's model",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, reader } = yield* orchard;

      const part = (skill: string, text: string) =>
        'User activated the skill "' +
        skill +
        '". Follow the loaded skill instructions.\n\n<skill-loaded name="' +
        skill +
        '" trigger="user-slash">\n' +
        text +
        "\n</skill-loaded>";

      const prune = part("prune", "Cut here.");
      yield* upload(
        "kimi-code",
        [
          line({ ...common, kind: "user", at: time(1), body: "/prune /plant" }),
          line({
            ...common,
            kind: "developer",
            at: time(1),
            body: [prune, part("plant", "Sow."), prune].join("\n"),
          }),
          line({ ...common, kind: "assistant", at: time(2), model, body: "Done" }),
        ],
        [
          {
            kind: "turn",
            key: "message",
            event: 1,
            at: time(1),
            until: time(2),
            outcome: "finished",
          },
        ],
      );
      yield* prepare;
      assert.match(yield* reader.client("SkillInsights", { ...period, model }), [
        { skill: "plant", loads: 1, characters: 4 },
        { skill: "prune", loads: 1, characters: 9 },
      ]);
    }),
  ),
);

test(
  "a DeepSeek activation hidden from the conversation has no example link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      for (const text of ["Cut.", "Cut.", "Sow."]) {
        yield* upload("deepseek", [
          line({
            ...common,
            kind: "context",
            at: time(1),
            body: '<skill_content name="prune">' + text + "</skill_content>",
          }),
        ]);
      }

      yield* prepare;
      assert.match(yield* read, [
        { skill: "prune", loads: 2, conversations: 2, characters: 8, example: null },
      ]);
    }),
  ),
);

test(
  "a Codex byte-limit notice disqualifies the size but keeps the characters shown",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;
      const output = "Cut…12 chars truncated…here.";
      yield* upload("codex", load("limited", 1, output));
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "prune",
          characters: 8,
          minimum: 8,
          latest: null,
          first: null,
          average: null,
          measured: 0,
        },
      ]);
    }),
  ),
);

test(
  "Codex helper output confirms the loaded files and excludes later excerpts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;
      const prune = "---\nname: prune\n---\nCut.\n";
      const plant = "---\nname: 'plant'\n---\nSow.\n";

      const script = (call: string, minute: number, code: string, output: string) => {
        const step = { ...common, call, model, at: time(minute) };

        return [
          line({ ...step, kind: "call", name: "exec", body: code }),
          line({
            ...step,
            kind: "result",
            body: "Script completed\nWall time 0.1 seconds\nOutput:\n\n" + output,
          }),
        ];
      };

      const events = [
        ...script("first", 1, 'await eval(load("run"))("cat /skills/prune/SKILL.md",9000)', prune),
        ...script(
          "both",
          2,
          'await eval(load("sh"))("cat /skills/prune/SKILL.md /skills/plant/SKILL.md")',
          prune + plant,
        ),
        ...script(
          "excerpt",
          3,
          "await eval(load('s'))(\"sed -n '1,220p' /skills/plant/SKILL.md\")",
          plant.slice(0, -2),
        ),
        ...script(
          "more",
          4,
          "await eval(load('s'))(\"sed -n '221,440p' /skills/plant/SKILL.md\")",
          "More",
        ),
        ...script("search", 5, 'await eval(load("s"))("rg plant /skills/plant/SKILL.md")', plant),
        ...script("failed", 6, 'await eval(load("run"))("cat /skills/prune/SKILL.md")', prune),
        ...script(
          "cut",
          7,
          'await eval(load("run"))("cat /skills/prune/SKILL.md")',
          "Warning: truncated output (original token count: 9999)\n\n" + prune,
        ),
      ];

      const rows = [{ kind: "tool", key: "failed", event: 10, outcome: "failed" }] as const;
      const original = yield* upload("codex", events, rows);
      yield* upload("codex", events, rows, original);
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "plant",
          loads: 2,
          repeats: 1,
          characters: 2 * plant.length - 2,
          measured: 2,
          average: 2 * plant.length - 2,
          latest: plant.length,
        },
        {
          skill: "prune",
          loads: 3,
          repeats: 2,
          characters: 3 * prune.length,
          measured: 2,
          average: null,
          latest: prune.length,
        },
      ]);
    }),
  ),
);

const launch = (call: string, minute: number) => {
  const step = { ...common, model, call, at: time(minute) };

  return [
    line({ ...step, kind: "call", name: "Skill", body: '{"skill":"prune"}' }),
    line({ ...step, kind: "result", body: "Launching skill: prune" }),
  ];
};

const callKey = (id: string) => createHash("sha256").update(id).digest("hex");

test(
  "a skill keeps its measured size until its part of a reread arrives",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, key, machineId, position, prepare, read } = yield* orchard;
      const recording = { ...key, tool: "claude-code" } as const;
      const pieces = [header, ...launch("load", 1)];

      const saved = yield* history.append(machineId, {
        ...recording,
        position,
        pieces,
        target: pieces.length,
      });

      assert(saved._tag === "Position");
      const log = { ...recording, transcript: saved.position };
      const skill = { kind: "skill", key: callKey("load"), characters: 1400 } as const;
      yield* history.activity(machineId, { ...log, rows: [skill] });
      yield* prepare;
      assert.match(yield* read, [{ loads: 1, characters: 1400 }]);

      const first = yield* history.activity(machineId, {
        ...log,
        events: 1,
        rows: [{ kind: "settings", key: "start", version: "2" }],
        chain: "b".repeat(32),
      });

      assert(first._tag === "Position");
      assert.match(yield* read, [{ loads: 1, characters: 1400 }]);
      yield* prepare;
      assert.match(yield* read, [{ loads: 1, characters: 1400 }]);

      yield* history.activity(machineId, {
        ...log,
        from: first.position,
        rows: [{ ...skill, characters: 800 }],
        chain: "c".repeat(32),
      });
      yield* prepare;
      assert.match(yield* read, [{ loads: 1, characters: 800 }]);
    }),
  ),
);

for (const split of [false, true]) {
  test(
    `a reminder followed by full instructions counts once across ${split ? "two uploads" : "one upload"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { history, key, machineId, position, prepare, read } = yield* orchard;
        const recording = { ...key, tool: "claude-code" } as const;
        const pieces = [header, ...launch("both", 1)];

        const saved = yield* history.append(machineId, {
          ...recording,
          position,
          pieces,
          target: pieces.length,
        });

        assert(saved._tag === "Position");
        const send = { ...recording, transcript: saved.position };
        const full = { kind: "skill", key: callKey("both"), characters: 1400 } as const;
        const notice = { ...full, characters: 105, notice: true } as const;

        const first = yield* history.activity(machineId, {
          ...send,
          rows: split ? [notice] : [notice, full],
        });

        assert(first._tag === "Position");

        if (split) {
          yield* prepare;
          assert.match(yield* read, [
            { loads: 1, first: null, latest: null, average: 105, characters: 105 },
          ]);

          const next = yield* history.activity(machineId, {
            ...send,
            from: first.position,
            rows: [full],
            chain: "b".repeat(32),
          });

          assert(next._tag === "Position");
        }

        yield* prepare;
        assert.match(yield* read, [
          {
            skill: "prune",
            loads: 1,
            measured: 1,
            repeats: 0,
            additions: 0,
            first: 1400,
            latest: 1400,
            characters: 1400,
            average: 1400,
          },
        ]);
      }),
    ),
  );
}

test(
  "an already-loaded notice adds text to a repeat without changing the last full size",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      yield* upload(
        "claude-code",
        [...launch("full", 1), ...launch("again", 2)],
        [
          { kind: "skill", key: callKey("full"), characters: 1400 },
          { kind: "skill", key: callKey("again"), characters: 105, notice: true },
        ],
      );
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "prune",
          loads: 2,
          measured: 2,
          repeats: 1,
          additions: 0,
          first: 1400,
          latest: 1400,
          average: 1505,
          characters: 1505,
        },
      ]);
    }),
  ),
);

test(
  "Claude Code measures new loads and counts reattached text separately",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      const input = (body: string, minute: number) =>
        line({ ...common, kind: "user", at: time(minute), body });

      const command =
        "<command-message>prune</command-message>\n<command-name>/prune</command-name>";

      const events = [
        ...launch("old", 1),
        ...launch("recent", 2),
        input("/prune", 3),
        input(command, 4),
        input(command, 5),
        ...launch("failed", 6),
      ];

      const rows = [
        { kind: "skill", key: callKey("recent"), characters: 80 },
        { kind: "skill", key: "not-a-call", characters: 9000 },
        { kind: "skill", key: "ordinary", event: 5, characters: 600 },
        { kind: "skill", key: "slash", event: 6, characters: 60 },
        {
          kind: "skill",
          key: "added-1",
          event: 6,
          at: time(4),
          reattached: "prune",
          characters: 15,
        },
        {
          kind: "skill",
          key: "added-2",
          event: 6,
          at: time(4),
          reattached: "prune",
          characters: 8,
        },
        {
          kind: "skill",
          key: "added-3",
          event: 6,
          at: time(4),
          reattached: "plant",
          characters: 20,
        },
        { kind: "skill", key: callKey("failed"), characters: 1000 },
        { kind: "tool", key: "failed", event: 8, outcome: "failed" },
      ] as const;

      const original = yield* upload("claude-code", events, rows);
      yield* upload("claude-code", events, rows, original);
      yield* prepare;
      assert.match(yield* read, [
        {
          skill: "plant",
          loads: 0,
          average: null,
          repeats: 0,
          characters: 20,
          additions: 1,
          addedCharacters: 20,
          latest: null,
          first: null,
        },
        {
          skill: "prune",
          loads: 3,
          measured: 2,
          repeats: 2,
          characters: 163,
          average: null,
          additions: 2,
          addedCharacters: 23,
          first: 80,
          latest: 60,
        },
      ]);
    }),
  ),
);

test(
  "a late Claude Code attachment counts on its own day without a new transcript event",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;
      yield* upload(
        "claude-code",
        [line({ ...common, kind: "user", at: time(-1), body: "Choose a branch." })],
        [
          {
            kind: "skill",
            key: "late",
            event: 1,
            at: time(1),
            characters: 32,
            reattached: "prune",
          },
        ],
      );
      yield* prepare;
      assert.match(yield* read, [
        { skill: "prune", loads: 0, conversations: 1, additions: 1, characters: 32, average: null },
      ]);
      yield* upload("codex", load("load", 4, "Cut."));
      yield* prepare;
      assert.match(yield* read, [
        { skill: "prune", loads: 1, conversations: 2, additions: 1, characters: 36, average: null },
      ]);
    }),
  ),
);

test(
  "a restored Claude request counts its inline skill once without command tags",
  liveEffect(() =>
    Effect.gen(function* () {
      const { upload, prepare, read } = yield* orchard;

      for (const prefix of ["", "From the orchard. "]) {
        yield* upload(
          "claude-code",
          [
            line({
              ...common,
              kind: "user",
              at: time(2),
              body: prefix + "Please /prune the pear tree",
            }),
          ],
          [{ kind: "skill", event: 1, key: randomUUID(), command: "prune", characters: 63 }],
        );
      }

      yield* prepare;
      assert.match(yield* read, [
        { skill: "prune", loads: 2, measured: 2, characters: 126, additions: 0 },
      ]);
    }),
  ),
);
