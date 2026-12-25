import { assert, test } from "ubqtest";

import { foldVersions } from "./foldVersions.ts";
import { savedFile, savedItem } from "./testLibrary.ts";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

const [base] = savedItem(1, {
  title: "Notes",
  kind: "document",
  files: [savedFile("notes.md")],
}).versions;

type Version = typeof base;

const decision: LibraryItem["decisions"][number] = {
  record: "0f0f7f8e-3f0a-4a53-9d5e-2d8f4b7f1c22",
  project: "0f0f7f8e-3f0a-4a53-9d5e-2d8f4b7f1c22",
  title: "Use this one",
  version: 4,
  explanation: null,
};

const savedAt = (version: number, minute: number, changes: Partial<Version> = {}): Version => ({
  ...base,
  version,
  savedAt: new Date(Date.UTC(2026, 8, 1, 6, minute)).toISOString(),
  ...changes,
});

const folded = (versions: LibraryItem["versions"], decisions: LibraryItem["decisions"] = []) =>
  foldVersions({ versions, decisions }).map((fold) => fold.map(({ version }) => version));

test("versions one client saved within ten minutes of each other share a line", () => {
  assert.deepEqual(
    folded([
      savedAt(1, 0),
      savedAt(2, 11),
      savedAt(3, 20),
      savedAt(4, 29),
      savedAt(5, 30, { savedBy: null }),
      savedAt(6, 31),
    ]),
    [[6], [5], [4, 3, 2], [1]],
  );
});

test("a version with a result or a decision is never folded away", () => {
  const result = { record: decision.record, title: "It fits", confirmed: true };

  const versions = [
    savedAt(1, 0),
    savedAt(2, 1, { results: [result] }),
    savedAt(3, 2),
    savedAt(4, 3),
    savedAt(5, 4),
  ] as const;

  assert.deepEqual(folded(versions, [decision]), [[5], [4, 3], [2, 1]]);
});
