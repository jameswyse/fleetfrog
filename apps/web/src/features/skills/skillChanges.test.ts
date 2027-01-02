import { assert, test } from "ubqtest";

import {
  changeKind,
  changesBetween,
  compareItem,
  draftChanges,
  hasNewContents,
} from "./skillChanges.ts";
import { draftOf, setOf, skillFile, skillItem, versionOf } from "./testSkills.ts";

const entry = skillFile("SKILL.md", "# Mulch\n");
const notes = skillFile("references/notes.md", "Use straw.\n");
const script = skillFile("scripts/spread.sh", "echo spread\n", { executable: true });

const mulch = skillItem("mulch", [entry, notes, script]);

const pathsOf = ({ files }: ReturnType<typeof compareItem>) => files.map(({ path }) => path);

test("only the files that differ are listed, each with the side it is missing from", () => {
  const edited = skillFile("SKILL.md", "# Mulch well\n");
  const added = skillFile("assets/bed.txt", "Bed\n");
  const change = compareItem("mulch", mulch, skillItem("mulch", [edited, script, added]));

  assert.equal(changeKind(change), "edited");
  assert.deepEqual(change.files, [
    { path: "SKILL.md", before: entry, after: edited },
    { path: "assets/bed.txt", before: null, after: added },
    { path: "references/notes.md", before: notes, after: null },
  ]);
});

test("a file that only became executable is a change without new contents", () => {
  const runnable = skillFile("references/notes.md", "Use straw.\n", { executable: true });
  const { files } = compareItem("mulch", mulch, skillItem("mulch", [entry, runnable, script]));

  assert.deepEqual(files, [{ path: "references/notes.md", before: notes, after: runnable }]);
  assert(files.every((file) => !hasNewContents(file)));
});

test("files machines can run come first, then other scripts, programs and archives, then the main file", () => {
  const another = skillFile("assets/bed.txt", "Bed\n");
  const tool = skillFile("tools/turn.py", "print('turn')\n");
  const seeds = skillFile("assets/seeds.ZIP", "seeds");
  const item = skillItem("mulch", [notes, entry, another, script, tool, seeds]);

  const expected = [
    "scripts/spread.sh",
    "assets/seeds.ZIP",
    "tools/turn.py",
    "SKILL.md",
    "assets/bed.txt",
    "references/notes.md",
  ];

  assert.deepEqual(pathsOf(compareItem("mulch", null, item)), expected);
  assert.deepEqual(pathsOf(compareItem("mulch", item, null)), expected);
});

test("the draft's changes are compared with the published set", () => {
  const prune = skillItem("prune");
  const edited = skillItem("mulch", [entry, script]);

  const changes = draftChanges(
    setOf(
      [versionOf(1, [mulch, prune])],
      [draftOf("mulch", edited), draftOf("prune", null), draftOf("sow", skillItem("sow"))],
    ),
  );

  assert.deepEqual(
    changes.map((change) => [change.name, changeKind(change), pathsOf(change)]),
    [
      ["mulch", "edited", ["references/notes.md"]],
      ["prune", "removed", ["SKILL.md"]],
      ["sow", "added", ["SKILL.md"]],
    ],
  );
  assert.equal(
    draftChanges(setOf([], [draftOf("mulch", mulch)]))
      .map(changeKind)
      .join(),
    "added",
  );
});

test("two versions differ by the items whose checksums differ, in order of name", () => {
  const edited = skillItem("mulch", [entry]);
  const [graft, prune, sow] = [skillItem("graft"), skillItem("prune"), skillItem("sow")];

  assert.deepEqual(
    changesBetween([sow, mulch, prune], [graft, prune, edited]).map((change) => [
      change.name,
      changeKind(change),
    ]),
    [
      ["graft", "added"],
      ["mulch", "edited"],
      ["sow", "removed"],
    ],
  );
  assert.deepEqual(changesBetween([mulch], [mulch]), []);
});
