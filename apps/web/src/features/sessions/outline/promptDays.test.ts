import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { listPrompts, ownPrompts, promptDays } from "./promptDays.ts";

import type { PromptTotals } from "@fleetfrog/protocol/domain/history";

const brisbane = DateTime.zoneMakeNamedUnsafe("Australia/Brisbane");

const sent = (ordinal: number, by: "person" | "agent", at: string | null = null) => ({
  ordinal,
  at,
  fromAgent: by === "agent",
  text: `Message ${ordinal}`,
});

const daysOf = (prompts: ReadonlyArray<ReturnType<typeof sent>>) =>
  promptDays(listPrompts({ prompts, started: [] }, null), brisbane).map(({ date, rows }) => ({
    date,
    rows: rows.map((row) =>
      row.kind === "agents" ? row.prompts.map(({ ordinal }) => ordinal) : row.prompt.ordinal,
    ),
  }));

test("messages from agents fold together between the person's prompts", () => {
  assert.deepEqual(
    daysOf([
      sent(1, "person"),
      sent(2, "agent"),
      sent(3, "agent"),
      sent(4, "person"),
      sent(5, "agent"),
      sent(6, "person"),
    ]),
    [{ date: null, rows: [1, [2, 3], 4, 5, 6] }],
  );
});

test("the message that began the session stays in view when an agent sent it", () => {
  assert.deepEqual(
    daysOf([sent(1, "agent"), sent(2, "agent"), sent(3, "agent"), sent(4, "person")]),
    [{ date: null, rows: [1, [2, 3], 4] }],
  );
});

test("nothing folds when every message came from an agent", () => {
  assert.deepEqual(daysOf([sent(1, "agent"), sent(2, "agent"), sent(3, "agent")]), [
    { date: null, rows: [1, 2, 3] },
  ]);
});

test("a long session splits into the reader's days, and a message without a time stays with the one before it", () => {
  const monday = Array.from({ length: 30 }, (_, index) =>
    sent(index, "person", "2026-09-07T13:59:00.000Z"),
  );

  const days = daysOf([
    ...monday,
    sent(30, "person"),
    sent(31, "person", "2026-09-07T14:01:00.000Z"),
  ]);

  assert.deepEqual(
    days.map(({ date, rows }) => [date, rows.length]),
    [
      ["2026-09-07", 31],
      ["2026-09-08", 1],
    ],
  );
});

test("work before the first prompt doesn't change how the prompts are grouped", () => {
  const prompts = [
    sent(1, "person"),
    ...Array.from({ length: 30 }, (_, index) =>
      sent(
        index + 2,
        "person",
        index < 19 ? "2026-09-07T01:00:00.000Z" : "2026-09-08T01:00:00.000Z",
      ),
    ),
  ];

  const opening = {
    ordinal: 0,
    startedAt: "2026-09-06T01:00:00.000Z",
    duration: 1000,
    ownDuration: 1000,
    cost: null,
  };

  const grouped = (count: number, totals: PromptTotals | null) =>
    promptDays(
      listPrompts({ prompts: prompts.slice(0, count), started: [] }, totals),
      brisbane,
    ).map(({ key, date, count: recorded }) => ({ key, date, recorded }));

  assert.deepEqual(grouped(31, [opening]), [
    { key: "day-1", date: "2026-09-07", recorded: 20 },
    { key: "day-21", date: "2026-09-08", recorded: 11 },
  ]);
  assert.deepEqual(grouped(31, [opening]), grouped(31, null));
  assert.equal(grouped(30, [opening]).length, 1);
});

test("the reader's own prompts leave out those an app sent on a schedule", () => {
  const scheduled = { ...sent(2, "person"), sender: { kind: "app", app: "T3 Code" } as const };

  const own = (prompts: ReadonlyArray<ReturnType<typeof sent>>) =>
    ownPrompts(listPrompts({ prompts, started: [] }, null)).map(({ ordinal }) => ordinal);

  assert.deepEqual(own([sent(1, "person"), scheduled, sent(3, "person")]), [1, 3]);
  assert.deepEqual(own([sent(1, "person"), sent(3, "person")]), []);
});
