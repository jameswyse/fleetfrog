import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { listPrompts, promptDays } from "./promptDays.ts";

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
