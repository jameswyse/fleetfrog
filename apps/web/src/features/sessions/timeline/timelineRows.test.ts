import { assert, describe, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { clockTicks, elapsedTicks } from "./axisTicks.ts";
import { openedRows, rowKey, type RowPlace } from "./timelineRows.ts";
import { evenScale } from "./timeScale.ts";
import { splitTime } from "./timeSplit.ts";

import type {
  PromptSteps,
  ReplyStep,
  TimelineRun,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

const lead = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0b01");
const surveyor = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0b02");
const assistant = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0b03");

type Time = number | null;

const reply = (ordinal: number, start: Time, end: Time): ReplyStep => ({
  kind: "reply",
  ordinal,
  start,
  end,
  texts: [ordinal],
  excerpt: null,
  model: null,
  tokens: null,
  cost: null,
});

const tool = (ordinal: number, start: Time, end: Time): ToolStep => ({
  kind: "tool",
  ordinal,
  start,
  end,
  result: null,
  name: "Bash",
  summary: "",
  failure: null,
});

const run = (
  session: typeof SessionId.Type,
  parent: number | null,
  [start, end]: readonly [Time, Time],
  steps: TimelineRun["steps"],
): TimelineRun => ({ session, ordinal: 0, parent, title: null, start, end, cost: null, steps });

const steps: PromptSteps = {
  startedAt: "2026-09-01T03:00:00.000Z",
  runs: [
    run(
      lead,
      null,
      [0, 100],
      [reply(1, 0, 10), tool(2, 10, 80), tool(4, null, null), reply(6, 80, 100)],
    ),
    run(surveyor, 0, [10, 70], [reply(1, 10, 20), reply(3, 60, 70)]),
    run(assistant, 1, [20, 60], [reply(1, 20, 60)]),
  ],
};

const place = (session: typeof SessionId.Type, step: RowPlace["step"]) => ({ session, step });

const shown = (opened: ReadonlyArray<RowPlace>, selected: RowPlace | null = null) =>
  openedRows(steps, opened.map(rowKey), selected).rows.map(({ place: { session, step }, level }) =>
    [level, session.slice(-2), step].join(" "),
  );

describe("timeline rows", () => {
  test("a subagent sits after the tool call that started it, closed until someone opens it", () => {
    assert.deepEqual(shown([]), [
      "1 01 reply-1",
      "1 01 tool-2",
      "1 01 tool-4",
      "1 02 subagent-0",
      "1 01 reply-6",
    ]);

    assert.deepEqual(shown([place(surveyor, "subagent-0")]), [
      "1 01 reply-1",
      "1 01 tool-2",
      "1 01 tool-4",
      "1 02 subagent-0",
      "2 02 reply-1",
      "2 03 subagent-0",
      "2 02 reply-3",
      "1 01 reply-6",
    ]);
  });

  test("a link to a nested step opens the subagents around it", () => {
    const aroundAssistant = [
      "1 01 reply-1",
      "1 01 tool-2",
      "1 01 tool-4",
      "1 02 subagent-0",
      "2 02 reply-1",
      "2 03 subagent-0",
      "2 02 reply-3",
      "1 01 reply-6",
    ];

    assert.deepEqual(shown([], place(assistant, "subagent-0")), aroundAssistant);

    assert.deepEqual(
      shown([], place(assistant, "reply-1")),
      aroundAssistant.toSpliced(6, 0, "3 03 reply-1"),
    );
  });
});

describe("a subagent whose events all carry one time", () => {
  test("starts at that time and ends at an unknown one, as its steps do", () => {
    const instant: PromptSteps = {
      startedAt: "2026-09-01T03:00:00.000Z",
      runs: [
        run(lead, null, [0, 100], [tool(1, 0, 100)]),
        run(surveyor, 0, [40, 40], [reply(1, 40, 40), tool(2, 40, 40)]),
      ],
    };

    const { rows } = openedRows(instant, [rowKey(place(surveyor, "subagent-0"))], null);

    assert.deepEqual(
      rows.map(({ start, end }) => [start, end]),
      [
        [0, 100],
        [40, null],
        [40, null],
        [40, null],
      ],
    );
  });
});

describe("where a prompt's time went", () => {
  test("time counts once: replies, then subagents, then tools", () => {
    assert.deepEqual(splitTime(steps, 100), {
      parts: { replies: 30, subagents: 60, tools: 10, unrecorded: 0 },
      overlaps: true,
    });
  });

  test("steps with no recorded time leave a gap instead of a guess", () => {
    const gaps: PromptSteps = {
      startedAt: null,
      runs: [run(lead, null, [0, 100], [reply(1, null, 10), tool(2, 10, 40), reply(4, 50, 90)])],
    };

    assert.deepEqual(splitTime(gaps, 100), {
      parts: { replies: 40, subagents: 0, tools: 30, unrecorded: 30 },
      overlaps: false,
    });
  });
});

describe("the time axis", () => {
  const minute = 60_000;
  const day = 1440 * minute;

  const times = (length: number) => elapsedTicks(evenScale(length)).map(({ at }) => at);

  test("marks round times, however long the prompt took", () => {
    assert.deepEqual(times(372_000), [0, 2 * minute, 4 * minute, 6 * minute]);
    assert.deepEqual(times(900), [0]);
    assert.deepEqual(times(30 * day), [0, 8 * day, 16 * day, 24 * day]);
  });

  test("marks round times on the reader's clock when the axis starts between them", () => {
    const at = (hour: number, of: number) => new Date(2026, 8, 1, hour, of).getTime();
    const hour = new Intl.DateTimeFormat(undefined, { hour: "numeric" });

    assert.deepEqual(clockTicks(at(9, 7), 170 * minute), [
      { at: 53 * minute, label: hour.format(at(10, 0)) },
      { at: 113 * minute, label: hour.format(at(11, 0)) },
    ]);
    assert.deepEqual(clockTicks(at(9, 0), 0.5 * minute)[0]?.at, 0);
  });
});
