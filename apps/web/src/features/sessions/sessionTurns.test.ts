import { assert, test } from "ubqtest";

import { anchorOf, ordinalOf, sessionTurns, startFor } from "./sessionTurns.ts";

import type { ConversationEntry } from "@fleetfrog/protocol/domain/history";

const said = (ordinal: number, kind: "user" | "assistant"): ConversationEntry => ({
  ordinal,
  kind,
  at: null,
  model: null,
  text: `Message ${ordinal}`,
  length: 10,
});

const call = (ordinal: number, result: number | null): ConversationEntry => ({
  ordinal,
  kind: "call",
  name: "Read",
  summary: "pumps.csv",
  result,
  failure: null,
});

const session: ReadonlyArray<ConversationEntry> = [
  { ordinal: 0, kind: "setup" },
  said(1, "user"),
  call(2, 5),
  call(3, null),
  { ordinal: 5, kind: "result" },
  { ordinal: 6, kind: "result" },
  said(7, "assistant"),
  call(8, 9),
  said(10, "user"),
];

test("each prompt starts a turn and calls between two messages share a group", () => {
  const turns = sessionTurns(session).map(({ prompt, blocks }) => ({
    prompt: prompt?.ordinal ?? null,
    blocks: blocks.map((block) =>
      block.kind === "steps" ? block.steps.map(({ ordinal }) => ordinal) : ordinalOf(block),
    ),
  }));

  assert.deepEqual(turns, [
    { prompt: null, blocks: [[0]] },
    { prompt: 1, blocks: [[2, 3, 6], 7, [8]] },
    { prompt: 10, blocks: [] },
  ]);
});

test("a match in a tool's output leads to the group that holds the call", () => {
  const turns = sessionTurns(session);
  assert.equal(anchorOf(turns, 5), 2);
  assert.equal(anchorOf(turns, 9), 8);
  assert.equal(anchorOf(turns, 10), 10);
});

test("a compaction splits the calls around it and stays in the prompt it happened in", () => {
  const compaction = { ordinal: 4, kind: "compaction", at: null, hasSummary: true } as const;

  const [turn, ...others] = sessionTurns([said(1, "user"), call(2, 3), compaction, call(5, 6)]);

  assert.deepEqual(
    turn?.blocks.map((block) => [block.kind, ordinalOf(block)]),
    [
      ["steps", 2],
      ["compaction", 4],
      ["steps", 5],
    ],
  );
  assert.equal(others.length, 0);
  assert.equal(anchorOf(turn ? [turn] : [], 4), 4);
});

test("an event with nothing to show leads to the closest one", () => {
  assert.equal(anchorOf(sessionTurns(session), 4), 2);
  assert.equal(anchorOf(sessionTurns(session.slice(1)), 0), 1);
});

test("an output whose call hasn't loaded is shown on its own", () => {
  const turns = sessionTurns(session.slice(4));
  assert.equal(anchorOf(turns, 5), 5);
});

test("a far-off match loads from close by instead of from its prompt", () => {
  const prompts = [
    { ordinal: 1, text: "First" },
    { ordinal: 400, text: "Second" },
  ];

  assert.equal(startFor(prompts, 90), 1);
  assert.equal(startFor(prompts, 400), 400);

  const start = startFor(prompts, 9000);
  assert(start > 400 && start < 9000);
  assert.equal(startFor([], 0), 0);
});
