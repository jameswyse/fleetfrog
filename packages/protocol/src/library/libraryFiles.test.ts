import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { FilePath, FilesToSave, isText, kindOf, leadOf, mediaTypeOf } from "./libraryFiles.ts";

const isPath = Schema.is(FilePath);
const isManifest = Schema.is(FilesToSave);
const manifest = (...paths: string[]) => paths.map((path) => ({ path, size: 1 }));

test("refuses a path that could leave its version's folder or not exist on disk", () => {
  for (const path of ["lid.stl", "assets/app.css", ".hidden", "Café plan (v2).md", "a..b/c...d"]) {
    assert.equal(isPath(path), true, path);
  }

  for (const path of [
    "",
    "/etc/passwd",
    "../lid.stl",
    "assets/../../lid.stl",
    "assets/..",
    "./lid.stl",
    "assets//app.css",
    "assets/",
    "..\\lid.stl",
    "lid\0.stl",
    "lid\n.stl",
    "\u{d800}.stl",
    `${"é".repeat(128)}.md`,
    `${"folder/".repeat(150)}lid.stl`,
  ]) {
    assert.equal(isPath(path), false, JSON.stringify(path));
  }
});

test("refuses files inside a Git folder, however its name is written", () => {
  for (const path of [
    ".git/config",
    "site/.git/HEAD",
    ".GIT/config",
    ".git./config",
    ".git /config",
    "git~1/config",
    ".g\u200cit/config",
    ".git::$INDEX_ALLOCATION/config",
    ".git",
  ]) {
    assert.equal(isManifest(manifest(path)), false, JSON.stringify(path));
    assert.equal(isPath(path), true, JSON.stringify(path));
  }

  assert.equal(isManifest(manifest(".gitignore", ".github/ci.yml", "notes.git/a.md")), true);
});

test("refuses files that would overwrite each other on a disk that ignores case or accents' form", () => {
  assert.equal(isManifest(manifest("lid.stl", "photos/lid.stl")), true);
  assert.equal(isManifest(manifest("lid.stl", "Lid.STL")), false);
  assert.equal(isManifest(manifest("caf\u00e9.md", "cafe\u0301.md")), false);
  assert.equal(isManifest(manifest("photos", "Photos/one.png")), false);
  assert.equal(isManifest([]), false);
});

test("names an item's kind and the file that stands for it", () => {
  const kindAndLead = (...paths: [string, ...string[]]) => {
    const named = (path: string) => ({ path, mediaType: mediaTypeOf(path) });
    const [first, ...rest] = paths;
    const files = [named(first), ...rest.map(named)] as const;
    const kind = kindOf(files);

    return [kind, leadOf(kind, files).path];
  };

  assert.deepEqual(kindAndLead("lid.step", "lid.stl"), ["model", "lid.stl"]);
  assert.deepEqual(kindAndLead("lid.step", "photo.jpg"), ["model", "lid.step"]);
  assert.deepEqual(kindAndLead("chart.png", "report.md"), ["document", "report.md"]);
  assert.deepEqual(kindAndLead("report.PDF"), ["document", "report.PDF"]);
  assert.deepEqual(kindAndLead("one.jpg"), ["image", "one.jpg"]);
  assert.deepEqual(kindAndLead("one.jpg", "two.png"), ["gallery", "one.jpg"]);
  assert.deepEqual(kindAndLead("poster.png", "demo.mp4"), ["video", "demo.mp4"]);
  assert.deepEqual(kindAndLead("app.js", "index.html"), ["website", "index.html"]);
  assert.deepEqual(kindAndLead("report.html"), ["document", "report.html"]);
  assert.deepEqual(kindAndLead("backup.zip"), ["file", "backup.zip"]);
  assert.deepEqual(kindAndLead("chime.mp3"), ["file", "chime.mp3"]);
  assert.deepEqual(kindAndLead("orders.xlsx"), ["file", "orders.xlsx"]);
  assert.deepEqual(kindAndLead("guide.docx"), ["file", "guide.docx"]);
});

test("code is text that stays a file, whatever case its name is in", () => {
  for (const path of ["sync.ts", "tools/Sync.PY", "deploy.sh", "Dockerfile", "build/makefile"]) {
    const mediaType = mediaTypeOf(path);

    assert.match(mediaType, /^text\/x-/u, path);
    assert.equal(isText(mediaType), true, path);
    assert.equal(kindOf([{ path, mediaType }]), "file", path);
  }

  assert.equal(mediaTypeOf("notes.dockerfile"), "application/octet-stream");
  assert.equal(mediaTypeOf("ts"), "application/octet-stream");
});
