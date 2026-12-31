import { Schema } from "effect";
import { assert, test } from "ubqtest";

import {
  freeName,
  LibraryName,
  longestName,
  nameFromTitle,
  nameKey,
  withExtensionOf,
} from "./libraryNames.ts";

const isName = Schema.is(LibraryName);

test("refuses a name that would act as a path", () => {
  for (const name of ["Backup: plan?.md", ".env", "...", "a..b", "計画書.md", "x".repeat(255)]) {
    assert.equal(isName(name), true, name);
  }

  for (const name of ["", "a/b", "a\\b", ".", "..", "a\nb", "a\0b", "\u{d800}", "x".repeat(256)]) {
    assert.equal(isName(name), false, JSON.stringify(name));
  }
});

test("treats capitals and the ways to write an accent as the same name", () => {
  assert.equal(nameKey("Caf\u00e9 Plan.md"), nameKey("CAFE\u0301 plan.MD"));
  assert.notEqual(nameKey("Résumé"), nameKey("Resume"));
  assert.notEqual(nameKey("Straße"), nameKey("STRASSE"));
});

test("names a file after its title and what it was saved as", () => {
  assert.equal(nameFromTitle("Lid drawing", "lid.stl"), "Lid drawing.stl");
  assert.equal(nameFromTitle("Lid drawing.STL", "out/lid.stl"), "Lid drawing.STL");
  assert.equal(nameFromTitle("Report v1.2", "docs/report.md"), "Report v1.2.md");
  assert.equal(nameFromTitle("Shed: in/out \\ up", "a.md"), "Shed: in-out - up.md");
  assert.equal(nameFromTitle("Settings", ".env"), "Settings");
  assert.equal(nameFromTitle("One\nline", "Makefile"), "One line");
  assert.equal(nameFromTitle(".md", "a.md"), ".md.md");
  assert.equal(nameFromTitle("..", null), "-");
  assert.equal(nameFromTitle("Field/guide", null), "Field-guide");
});

test("keeps the longest titles in any script, and room for the extension", () => {
  for (const letter of ["x", "計", "é", "😀"]) {
    const title = letter.repeat(240 / letter.length);
    assert.equal(nameFromTitle(title, "a.markdown"), `${title}.markdown`);
    assert.equal(isName(freeName(title, { taken: new Set([nameKey(title)]), folder: true })), true);
  }

  const longest = `${"x".repeat(longestName - 3)}.md`;
  const free = freeName(longest, { taken: new Set([longest]), folder: false });
  assert.equal(free, `${"x".repeat(longestName - 5)} 2.md`);

  const emoji = freeName(`x${"😀".repeat(125)}.md`, {
    taken: new Set([nameKey(`x${"😀".repeat(125)}.md`)]),
    folder: false,
  });

  assert.equal(isName(emoji), true);
});

test("numbers a taken name before its extension", () => {
  const taken = new Set(["backlog.md", "backlog 2.md", "v1.2"]);
  assert.equal(freeName("Backlog.md", { taken, folder: false }), "Backlog 3.md");
  assert.equal(freeName("Backlog", { taken, folder: false }), "Backlog");
  assert.equal(freeName("v1.2", { taken, folder: true }), "v1.2 2");
});

test("gives a file the extension of its new contents", () => {
  assert.equal(withExtensionOf("Lid.stl", "new/lid.STL"), "Lid.stl");
  assert.equal(withExtensionOf("Lid.step", "lid.stl"), "Lid.stl");
  assert.equal(withExtensionOf("Notes", "notes.md"), "Notes.md");
  assert.equal(withExtensionOf("Notes.md", "Makefile"), "Notes");
});
