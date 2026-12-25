import assert from "node:assert/strict";

import { test } from "ubqtest";

import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";

import { filesIn } from "./droppedFiles.ts";

interface Folder {
  readonly [name: string]: string | Folder;
}

const mostEntriesChromiumReads = 100;

const notNeeded = () => assert.fail("Only the folder's own files are needed.");

const filesystem: FileSystem = {
  name: "dropped",
  get root() {
    return notNeeded();
  },
};

function entry(name: string, content: string | Folder, inside = ""): FileSystemEntry {
  const fullPath = `${inside}/${name}`;
  const shared = { name, fullPath, filesystem, getParent: notNeeded };

  if (typeof content === "string") {
    const file: FileSystemFileEntry = {
      ...shared,
      isFile: true,
      isDirectory: false,
      file: (found) => found(new File([content], name)),
    };

    return file;
  }

  const folder: FileSystemDirectoryEntry = {
    ...shared,
    isFile: false,
    isDirectory: true,
    getDirectory: notNeeded,
    getFile: notNeeded,
    createReader: () => {
      const entries = Object.entries(content).map(([key, value]) => entry(key, value, fullPath));

      return {
        readEntries: (found) => found(entries.splice(0, mostEntriesChromiumReads)),
      };
    },
  };

  return folder;
}

const many = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`${index}.txt`, ""]));

test("a dropped folder gives every file under it, without the hidden ones", async () => {
  const { files, leftOut } = await filesIn([
    entry("notes.md", "Check the lid."),
    entry("pump", { "lid.stl": "", drawings: { "lid.pdf": "" }, ".git": { config: "" } }),
  ]);

  assert.deepEqual(
    files.map(({ path }) => path),
    ["notes.md", "pump/lid.stl", "pump/drawings/lid.pdf"],
  );
  assert(leftOut);
});

test("a repository's own files can be dropped together, without its Git folder", async () => {
  const { files, leftOut } = await filesIn([
    entry(".git", { config: "" }),
    entry(".editorconfig", ""),
    entry("README.md", ""),
  ]);

  assert.deepEqual(
    files.map(({ path }) => path),
    [".editorconfig", "README.md"],
  );
  assert(leftOut);
});

test("a dropped file that isn't on a disk is kept", async () => {
  const { files } = await filesIn([new File(["pond"], "pond.png")]);
  assert.deepEqual(
    files.map(({ path }) => path),
    ["pond.png"],
  );
});

test("a folder with more files than the browser reads at once gives all of them", async () => {
  const { files } = await filesIn([entry("photos", many(250))]);
  assert.equal(files.length, 250);
});

test("reading stops once there are more files than an item can have", async () => {
  const { files } = await filesIn([entry("photos", many(maximumFiles + 500))]);
  assert.equal(files.length, maximumFiles + 1);
});
