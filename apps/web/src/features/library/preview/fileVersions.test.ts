import { assert, test } from "ubqtest";

import { savedFile } from "../testLibrary.ts";
import { followFiles } from "./fileVersions.ts";

const saved = (path: string, contents: string) => ({ ...savedFile(path), sha256: contents });

test("a missing file opens from the version that has it again", () => {
  const lost = { ...saved("notes.md", "a"), missing: true };
  const first = followFiles(new Map(), { version: 1, versions: [1], files: [lost] });
  const files = [saved("notes.md", "a")];

  assert.equal(
    followFiles(first, { version: 2, versions: [2, 1], files }).get("notes.md")?.version,
    2,
  );
});

test("a file keeps its address until it changes or the version it came from goes", () => {
  const first = followFiles(new Map(), {
    version: 1,
    versions: [1],
    files: [saved("notes.md", "a"), saved("lid.png", "b"), saved("index.html", "c")],
  });

  const files = [saved("notes.md", "changed"), saved("lid.png", "b"), saved("index.html", "c")];
  const second = followFiles(first, { version: 2, versions: [2, 1], files });

  const versionsOf = (followed: typeof first) =>
    Object.fromEntries(Array.from(followed, ([path, { version }]) => [path, version]));

  assert.deepEqual(versionsOf(second), { "notes.md": 2, "lid.png": 1, "index.html": 2 });
  assert.deepEqual(versionsOf(followFiles(second, { version: 3, versions: [3, 2], files })), {
    "notes.md": 2,
    "lid.png": 3,
    "index.html": 3,
  });
});
