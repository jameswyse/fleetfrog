import { assert, describe, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { sessionGroups } from "./sessionGroups.ts";

import type { PromptTotals, StartedTotals } from "@fleetfrog/protocol/domain/history";

const nine = Date.UTC(2026, 8, 1, 9);
const minutes = (count: number) => nine + count * 60_000;
const time = (count: number) => new Date(minutes(count)).toISOString();

const session = (
  name: number,
  from: number | null,
  until: number | null,
): StartedTotals[number] => ({
  session: SessionId.make(`a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0c0${name}`),
  kind: "app",
  title: `Session ${name}`,
  tool: "codex",
  machine: "f5e72945-9dfe-4537-9617-cd0af1b41e7c",
  startedAt: from === null ? null : time(from),
  activeAt: until === null ? null : time(until),
  started: 0,
  startedTools: [],
  cost: null,
});

const prompt = (from: number, length: number | null): PromptTotals[number] => ({
  ordinal: from,
  startedAt: time(from),
  duration: 60 * 60_000,
  ownDuration: length === null ? null : length * 60_000,
  cost: null,
});

const titles = (sessions: ReadonlyArray<{ readonly session: StartedTotals[number] }>) =>
  sessions.map((row) => row.session.title);

describe("sessions beneath the one that started them", () => {
  test("share a scale until nothing has run for five minutes", () => {
    const groups = sessionGroups(
      [session(1, 0, 40), session(2, 5, 10), session(3, 44, 50), session(4, 55, 60)],
      [],
    );

    assert.deepEqual(
      groups.map((group) => [
        titles(group.sessions),
        group.kind === "dated" && [group.start, group.end],
      ]),
      [
        [
          ["Session 1", "Session 2", "Session 3"],
          [minutes(0), minutes(50)],
        ],
        [["Session 4"], [minutes(55), minutes(60)]],
      ],
    );
  });

  test("count as running at once only while they overlap", () => {
    const most = (...sessions: StartedTotals) =>
      sessionGroups(sessions, []).map((group) => group.kind === "dated" && group.mostAtOnce);

    assert.deepEqual(most(session(1, 0, 10), session(2, 10, 20), session(3, 21, 30)), [1]);
    assert.deepEqual(
      most(session(1, 0, 60), session(2, 5, 10), session(3, 8, 20), session(4, 12, 15)),
      [3],
    );
  });

  test("show the starting session's work only while they ran", () => {
    const started = [session(1, 10, 30), session(2, 60, 70)];
    const prompts = [prompt(0, 15), prompt(20, 5), prompt(26, 0), prompt(28, 20)];

    const work = (known: PromptTotals) =>
      sessionGroups(started, known).map((group) =>
        group.kind === "dated"
          ? [
              group.working.map(({ start, end }) => [start, end]),
              group.worked === null ? null : group.worked / 60_000,
            ]
          : [],
      );

    const bars = [
      [minutes(10), minutes(15)],
      [minutes(20), minutes(25)],
      [minutes(28), minutes(30)],
    ];

    assert.deepEqual(work(prompts), [
      [bars, 12],
      [[], 0],
    ]);
    assert.deepEqual(work([...prompts, prompt(50, null)]), [
      [bars, null],
      [[], null],
    ]);
  });

  test("recorded at a single moment keep their place without a length", () => {
    const groups = sessionGroups(
      [session(1, 0, 10), session(2, 5, 5), session(3, 30, 30)],
      [prompt(0, 60)],
    );

    assert.deepEqual(
      groups.map((group) => [
        titles(group.sessions),
        group.kind === "dated" && [group.mostAtOnce, group.worked],
      ]),
      [
        [
          ["Session 1", "Session 2"],
          [null, 10 * 60_000],
        ],
        [["Session 3"], [null, null]],
      ],
    );
  });

  test("with no known times come last, apart from the scales", () => {
    const groups = sessionGroups([session(1, 0, 10), session(2, null, null)], []);

    assert.deepEqual(
      groups.map(({ kind, sessions }) => [kind, titles(sessions)]),
      [
        ["dated", ["Session 1"]],
        ["undated", ["Session 2"]],
      ],
    );
  });
});
