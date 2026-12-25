import assert from "node:assert/strict";

import { test } from "ubqtest";

import { describeProblems, filesFromInput, inOrder, placeFiles, titleFrom } from "./chosenFiles.ts";

const chosen = (...paths: string[]) =>
  filesFromInput(
    paths.map((path) =>
      Object.defineProperty(
        new File(["pond"], path.slice(path.lastIndexOf("/") + 1)),
        "webkitRelativePath",
        { value: path.includes("/") ? path : "" },
      ),
    ),
  );

const placed = (...paths: string[]) =>
  placeFiles(inOrder(chosen(...paths).files)).map(({ path }) => path);

test("one folder's files are kept as they were inside it, and it names the item", () => {
  assert.deepEqual(placed("pump/README.md", "pump/drawings/lid.stl"), [
    "README.md",
    "drawings/lid.stl",
  ]);
  assert.equal(titleFrom(chosen("pump/README.md").files), "pump");
  assert.equal(titleFrom(chosen("report.final.md").files), "report.final");
  assert.equal(titleFrom(chosen(".editorconfig").files), ".editorconfig");
});

test("a folder's own files come before the ones in folders inside it, each by name", () => {
  assert.deepEqual(
    placed("pump/drawings/p10.png", "pump/drawings/p9.png", "pump/README.md", "pump/lid.stl"),
    ["lid.stl", "README.md", "drawings/p9.png", "drawings/p10.png"],
  );
  assert.deepEqual(placed("pump/lid.stl", "notes.md", "brief.md"), [
    "notes.md",
    "brief.md",
    "pump/lid.stl",
  ]);
});

test("folders keep their names when there is more than one thing to save", () => {
  const both = ["pond/README.md", "pump/README.md"];
  assert.deepEqual(placed(...both), both);
  assert.deepEqual(placed("notes.md", "pump/README.md"), ["notes.md", "pump/README.md"]);
  assert.deepEqual(placed("pump/lid.stl", "pump-old/lid.stl"), [
    "pump/lid.stl",
    "pump-old/lid.stl",
  ]);
});

test("hidden files inside a folder are left out, but one chosen by itself is kept", () => {
  const folder = chosen("pump/.env", "pump/.git/config", "pump/README.md");
  assert.deepEqual(
    folder.files.map(({ path }) => path),
    ["pump/README.md"],
  );
  assert(folder.leftOut);
  assert.deepEqual(placed(".editorconfig"), [".editorconfig"]);
  assert(!chosen(".editorconfig").leftOut);
  assert.deepEqual(placed(".git", ".git/config", "README.md"), ["README.md"]);
});

test("the same name in different folders is fine, but not twice in one place", () => {
  const problems = (...paths: string[]) =>
    describeProblems(chosen(...paths).files, null).map((problem) => problem !== null);

  assert.deepEqual(problems("pump/a/lid.stl", "pump/b/lid.stl"), [false, false]);
  assert.deepEqual(problems("pump/lid.stl", "pump/Lid.STL"), [false, true]);
  assert.deepEqual(problems("pump/lid/a.stl", "pump/lid"), [false, true]);
});
