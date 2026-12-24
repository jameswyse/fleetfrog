import { assert, test } from "ubqtest";

import { findMoves } from "./findMoves.ts";

const event = (kind: string, at: string, body: string) => ({
  place: `${kind} ${at}`,
  text: `${at} ${body}`,
});

const header = event("session", "1", "/orchard");
const prompt = event("user", "2", "Prune the pears");
const reply = event("assistant", "3", "Pruned");
const summary = event("user", "4", "The pears are pruned");
const thanks = event("user", "5", "Thanks");
const queued = event("user", "3", "And the plums");
const later = event("user", "4", "And water them");

test("events after an inserted one move by how many were inserted before them", () => {
  assert.deepEqual(
    findMoves(
      [header, prompt, reply, summary, thanks],
      [header, prompt, reply, queued, summary, later, later, thanks],
    ),
    [
      { from: 3, by: 1 },
      { from: 4, by: 3 },
    ],
  );
});

test("an event keeps its place when only its kind or its text changed", () => {
  const compaction = event("compaction", "4", "The pears are pruned");
  const redacted = event("assistant", "3", "[redacted]");

  assert.deepEqual(
    findMoves(
      [header, prompt, reply, summary, thanks],
      [header, prompt, redacted, queued, compaction, thanks],
    ),
    [{ from: 3, by: 1 }],
  );
});

test("new events at the end move nothing", () => {
  assert.deepEqual(findMoves([header, prompt], [header, prompt, reply, thanks]), []);
});

test("a transcript that shares nothing with the one before moves nothing", () => {
  assert.deepEqual(findMoves([prompt, reply], [header, summary, thanks]), []);
});
