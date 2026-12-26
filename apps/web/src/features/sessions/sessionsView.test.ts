import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { ungrouped } from "../overview/overviewSections.ts";
import { describeCounts, sessionFilter, sessionPlaces } from "./sessionsView.ts";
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
  const described = describeCounts(rows, { agents: ["codex"], projects: [orchard] }, places, null);
  assert.equal(described.found, 4);

  assert.deepEqual(counts(described.projects), {
    "No project": 16,
    Orchard: 4,
    "Unknown project": 32,
    Workshop: 0,
  });

  assert.deepEqual(counts(described.agents), { "Claude Code": 2, Codex: 4 });
});

test("only providers with sessions are offered, and one already chosen can be cleared", () => {
  const described = describeCounts(rows, { agents: ["pi"], projects: [orchard] }, places, null);

  assert.deepEqual(counts(described.agents), { "Claude Code": 2, Codex: 4, Pi: 0 });
});

test("until sessions load, only machines that collect them are offered, then every machine that has some", () => {
  const server = "4fb1a9b0-0000-4000-8000-3f1c5a0a7d11";

  const withServer = sessionPlaces({
    ...snapshot,
    machines: [
      ...snapshot.machines,
      { machineId: server, label: "Server", features: { repositories: true, sessions: false } },
    ],
  });

  const offered = (loaded: Parameters<typeof describeCounts>[0]) =>
    describeCounts(loaded, {}, withServer, null).machines.map(({ label }) => label);

  assert.deepEqual(offered(null), ["Studio"]);
  assert.deepEqual(offered([{ project: orchard, machine: server, tool: "codex", sessions: 1 }]), [
    "Server",
  ]);
});

test("groups count every session, and only known projects belong to one", () => {
  const { groups } = describeCounts(rows, { agents: ["codex"] }, places, null);
  assert.deepEqual(counts(groups), { All: 62, Garden: 6, "Other projects": 8 });
});

test("a search too common to count shows no totals", () => {
  const described = describeCounts(null, {}, places, null);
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

test("a chosen project outside the chosen group stays in the choices, matching nothing", () => {
  const { projects } = describeCounts(rows, { group: garden, projects: [workshop] }, places, null);

  assert.deepEqual(
    projects.map(({ value, count }) => [value, count]),
    [
      [orchard, 6],
      [workshop, 0],
    ],
  );
});

test("a link to a deleted group shows every session", () => {
  assert.deepEqual(sessionFilter({ group: removed }, places, day), {});
  assert.equal(describeCounts(rows, { group: removed }, places, null).found, 62);
});
