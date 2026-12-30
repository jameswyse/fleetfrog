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

const savedAt = (version: number, minute: number, changes: Partial<Version> = {}): Version => ({
  ...base,
  version,
  savedAt: new Date(Date.UTC(2026, 8, 1, 6, minute)).toISOString(),
  ...changes,
});

const folded = (versions: LibraryItem["versions"]) =>
  foldVersions(versions).map((fold) => fold.map(({ version }) => version));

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
