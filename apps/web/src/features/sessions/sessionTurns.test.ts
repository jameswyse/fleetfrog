import { assert, test } from "ubqtest";

import { anchorOf, sessionTurns, startFor } from "./sessionTurns.ts";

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
      block.kind === "message" ? block.message.ordinal : block.steps.map(({ ordinal }) => ordinal),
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
