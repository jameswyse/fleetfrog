import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { sessionPlaces } from "../sessions/sessionsView.ts";
import { orchard, snapshot, studio, workshop } from "../sessions/testSessions.ts";
import { describeCounts, libraryFilter } from "./libraryView.ts";

const places = sessionPlaces({
  ...snapshot,
  directory: { revision: 1, groups: [], appearances: [] },
});

const day = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };

const rows = [
  { project: orchard, folder: null, machine: studio, kind: "image", items: 1 },
  { project: orchard, folder: null, machine: studio, kind: "gallery", items: 2 },
  { project: orchard, folder: null, machine: null, kind: "document", items: 4 },
  { project: workshop, folder: null, machine: studio, kind: "model", items: 8 },
  { project: null, folder: null, machine: null, kind: "gallery", items: 16 },
] as const;

const counts = (
  options: ReadonlyArray<{ readonly label: string; readonly count: number | null }>,
) => Object.fromEntries(options.map(({ label, count }) => [label, count]));

test("galleries count and filter as images", () => {
  const { types, found } = describeCounts(rows, { type: "images" }, places, null);
  assert.equal(found, 19);
  assert.deepEqual(counts(types), { Documents: 4, Images: 19, "3D models": 8 });
  assert.deepEqual(libraryFilter({ type: "images" }, day).kinds?.toSorted(), ["gallery", "image"]);
});

test("each filter counts what choosing it would show alongside the other filters", () => {
  const described = describeCounts(rows, { type: "images", projects: [orchard] }, places, null);
  assert.equal(described.found, 3);
  assert.deepEqual(counts(described.projects), { "No project": 16, Orchard: 3, Workshop: 0 });
  assert.deepEqual(counts(described.machines), { Studio: 3, Unknown: 0 });
  assert.deepEqual(counts(described.types), { Documents: 4, Images: 3, "3D models": 0 });
});

test("known names stay in the choices when the Library can't be counted", () => {
  const { projects, types } = describeCounts(null, {}, places, null);
  assert.deepEqual(counts(projects), { "No project": null, Orchard: null, Workshop: null });
  assert.equal(counts(types).Documents, null);
});

test("a project counts what it holds outside the chosen folder, because choosing it clears the folder", () => {
  const filed = [{ ...rows[0], folder: "Plans" }, ...rows.slice(1)];
  const search = { projects: [orchard], folders: ["Plans"] };
  const { found, projects } = describeCounts(filed, search, places, null);
  assert.equal(found, 1);
  assert.deepEqual(counts(projects), { "No project": 16, Orchard: 7, Workshop: 8 });
});

test("a folder chosen in another spelling counts its items under that spelling", () => {
  const filed = [{ ...rows[0], folder: "Reports" }, ...rows.slice(1)];
  const search = { projects: [orchard], folders: ["reports"] };
  const { found, folders } = describeCounts(filed, search, places, null);
  assert.equal(found, 1);
  assert.deepEqual(counts(folders), { "No folder": 6, reports: 1 });
});

test("a type with no items stays in the list while it is chosen", () => {
  assert.deepEqual(counts(describeCounts(rows, { type: "video" }, places, null).types), {
    Documents: 4,
    Images: 19,
    Video: 0,
    "3D models": 8,
  });
});

test("saved days become times in the viewer's time zone", () => {
  assert.deepEqual(libraryFilter({ from: "2026-09-01", to: "2026-09-02" }, day), {
    from: "2026-08-31T14:00:00.000Z",
    to: "2026-09-02T14:00:00.000Z",
  });
});
