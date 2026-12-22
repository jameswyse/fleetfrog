import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { ungrouped } from "../overview/overviewSections.ts";
import { describeCounts, plainText, sessionFilter, sessionPlaces } from "./sessionsView.ts";
import { orchard, snapshot, studio, workshop } from "./testSessions.ts";

const garden = "7d8f6a3a-1f7e-4b0e-8a57-b2a1c43c4c01";
const laptop = "f5e72945-9dfe-4537-9617-cd0af1b41e7d";

const places = sessionPlaces({
  ...snapshot,
  directory: {
    revision: 1,
    groups: [{ id: garden, name: "Garden", color: null, icon: null }],
    appearances: [{ projectId: orchard, groupId: garden, icon: null, revision: 1 }],
  },
});

const day = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };
const removed = "f036d74d-0000-4000-8000-137910dc4934";

const rows = [
  { project: orchard, machine: studio, tool: "codex", sessions: 4 },
  { project: orchard, machine: laptop, tool: "claude-code", sessions: 2 },
  { project: workshop, machine: studio, tool: "claude-code", sessions: 8 },
  { project: null, machine: laptop, tool: "codex", sessions: 16 },
  { project: removed, machine: laptop, tool: "codex", sessions: 32 },
] as const;

const counts = (
  options: ReadonlyArray<{ readonly label: string; readonly count: number | null }>,
) => Object.fromEntries(options.map(({ label, count }) => [label, count]));

test("each filter counts what choosing it would show alongside the other filters", () => {
  const described = describeCounts(rows, { agents: ["codex"], projects: [orchard] }, places);
  assert.equal(described.found, 4);

  assert.deepEqual(counts(described.projects), {
    "No project": 16,
    Orchard: 4,
    "Unknown project": 32,
    Workshop: 0,
  });

  assert.deepEqual(counts(described.agents), { "Claude Code": 2, Codex: 4 });
});

test("groups count every session, and only known projects belong to one", () => {
  const { groups } = describeCounts(rows, { agents: ["codex"] }, places);
  assert.deepEqual(counts(groups), { All: 62, Garden: 6, "Other projects": 8 });
});

test("a search too common to count shows no totals", () => {
  const described = describeCounts(null, {}, places);
  assert.equal(described.found, null);
  assert.deepEqual(counts(described.groups), { All: null, Garden: null, "Other projects": null });
  assert.deepEqual(counts(described.projects), {
    "No project": null,
    Orchard: null,
    Workshop: null,
  });
});

test("a group narrows the list to its projects", () => {
  assert.deepEqual(sessionFilter({ group: garden }, places, day), { projects: [orchard] });
  assert.deepEqual(sessionFilter({ group: ungrouped }, places, day), { projects: [workshop] });
  assert.deepEqual(sessionFilter({ projects: [null] }, places, day), { projects: [null] });
});

test("a project outside the chosen group matches nothing instead of everything", () => {
  assert.equal(sessionFilter({ group: garden, projects: [workshop] }, places, day), null);
});

test("a link to a deleted group shows every session", () => {
  assert.deepEqual(sessionFilter({ group: removed }, places, day), {});
  assert.equal(describeCounts(rows, { group: removed }, places).found, 62);
});

test("a preview reads as plain text and keeps paths and unfinished formatting legible", () => {
  assert.deepEqual(
    [
      "**Done.** `pump.ts` now stops at the [high mark](https://example.test/mark).",
      "## Result Kept `src/**/*.ts` and **/fixtures, see [the no",
      "Fixed (**twice**) in [notes](https://example.test/a-very-lo…",
      "Closes #12, costs 2 ** 3 and names snake_case",
    ].map(plainText),
    [
      "Done. pump.ts now stops at the high mark.",
      "Result Kept src/**/*.ts and **/fixtures, see [the no",
      "Fixed (twice) in notes",
      "Closes #12, costs 2 ** 3 and names snake_case",
    ],
  );
});
