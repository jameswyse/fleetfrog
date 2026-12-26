import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { listing, savedFile, savedItem } from "../testLibrary.ts";
import {
  expectedSections,
  foldOlder,
  projectGroups,
  sectionItems,
  shownSections,
} from "./libraryGroups.ts";

const day = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };

const row = { folder: null, machine: null, kind: "document", items: 1 } as const;

const asSaved = (changes: { readonly folder?: string | null; readonly pinned?: boolean }) =>
  listing(
    savedItem(1, { title: "Plan", kind: "document", files: [savedFile("a.md")], ...changes }),
  );

const savedOn = (days: ReadonlyArray<string>) =>
  projectGroups(
    days.map((saved, index) => ({
      ...row,
      project: `project-${index}`,
      latest: `${saved}T02:00:00.000Z`,
    })),
  );

test("a project counts every kind of item, and the latest activity comes first", () => {
  const groups = projectGroups([
    { ...row, project: "orchard", items: 2, latest: "2026-09-01T02:00:00.000Z" },
    { ...row, project: "workshop", items: 4, latest: "2026-09-05T02:00:00.000Z" },
    { ...row, project: "orchard", kind: "image", items: 3, latest: "2026-09-08T02:00:00.000Z" },
  ]);

  assert.deepEqual(
    groups.map(({ project, items }) => [project, items]),
    [
      ["orchard", 5],
      ["workshop", 4],
    ],
  );
});

test("projects untouched for 30 days fold together, after the first five", () => {
  const { recent, older } = foldOlder(
    savedOn([
      "2026-09-09",
      "2026-09-08",
      "2026-07-05",
      "2026-07-04",
      "2026-07-03",
      "2026-07-02",
      "2026-07-01",
    ]),
    day,
  );

  assert.equal(recent.length, 5);
  assert.deepEqual(
    older.map(({ project }) => project),
    ["project-5", "project-6"],
  );
});

test("a sixth project saved 30 days ago still shows", () => {
  const days = Array.from({ length: 7 }, () => "2026-08-11");
  assert.equal(foldOlder(savedOn(days), day).recent.length, 7);
});

test("one older project shows instead of folding alone", () => {
  const days = ["2026-09-09", "2026-09-08", "2026-09-07", "2026-09-06", "2026-09-05", "2026-01-01"];
  assert.equal(foldOlder(savedOn(days), day).older.length, 0);
});

test("a project with no folders is split by date, unless another order would scatter the dates", () => {
  const sections = "folder";
  assert.equal(shownSections({ sections, sort: { by: "saved", descending: true } }, false), "date");
  assert.equal(
    shownSections({ sections, sort: { by: "title", descending: false } }, false),
    "none",
  );
});

test("folders named after the built-in sections stay apart from them", () => {
  const sections = sectionItems(
    [
      asSaved({ pinned: true }),
      asSaved({ folder: "Pinned" }),
      asSaved({ folder: "No folder" }),
      asSaved({ folder: null }),
    ],
    {
      view: { sections: "folder", sort: { by: "saved", descending: true } },
      day,
      hasFolders: true,
      offersNoFolder: false,
    },
  );

  assert.deepEqual(
    sections.map(({ title, items }) => [title, items.length]),
    [
      ["Pinned", 1],
      ["Pinned", 1],
      ["No folder", 1],
      ["No folder", 1],
    ],
  );
  assert.equal(new Set(sections.map(({ key }) => key)).size, 4);
});

test("a loading project holds a place for each folder that its first items will fill", () => {
  const [group] = projectGroups([
    { ...row, project: "orchard", folder: null, items: 4 },
    { ...row, project: "orchard", folder: "reports", items: 3 },
    { ...row, project: "orchard", folder: "Mockups", items: 1 },
    { ...row, project: "orchard", folder: "Mockups", kind: "image", items: 1 },
  ]);

  assert.deepEqual(
    group &&
      expectedSections(
        group,
        { sections: "folder", sort: { by: "saved", descending: true } },
        6,
      ).map(({ title, count }) => [title, count]),
    [
      ["Mockups", 2],
      ["reports", 3],
      ["No folder", 1],
    ],
  );
});
