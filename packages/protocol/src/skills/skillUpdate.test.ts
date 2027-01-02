import { assert, test } from "ubqtest";

import { hasSameFiles, planUpdate } from "./skillUpdate.ts";

import type { SkillFile } from "./skillSet.ts";

const file = (path: string, letter: string, executable = false): SkillFile => ({
  path,
  checksum: letter.repeat(64),
  size: 1,
  executable,
});

const planned = (base: SkillFile[], mine: SkillFile[], theirs: SkillFile[]) => {
  const { files, conflicts } = planUpdate({ files: base }, { files: mine }, { files: theirs });

  return {
    files: files.map(({ path, checksum, executable }) => [path, checksum[0], executable]),
    conflicts: conflicts.map(({ path, base: was, mine: own, theirs: sent, executable }) => [
      path,
      was?.checksum[0] ?? null,
      own?.checksum[0] ?? null,
      sent?.checksum[0] ?? null,
      executable,
    ]),
  };
};

test("a file only one side changed, added or removed takes that side", () => {
  assert.deepEqual(
    planned(
      [file("SKILL.md", "a"), file("mine.md", "a"), file("gone.md", "a"), file("cut.md", "a")],
      [file("SKILL.md", "a"), file("mine.md", "b"), file("gone.md", "a"), file("new.md", "c")],
      [file("SKILL.md", "d"), file("mine.md", "a"), file("cut.md", "a"), file("sent.md", "e")],
    ),
    {
      files: [
        ["SKILL.md", "d", false],
        ["mine.md", "b", false],
        ["new.md", "c", false],
        ["sent.md", "e", false],
      ],
      conflicts: [],
    },
  );
});

test("a file both sides changed differently waits for a choice, and the same change doesn't", () => {
  assert.deepEqual(
    planned(
      [file("SKILL.md", "a"), file("same.md", "a"), file("cut.md", "a"), file("kept.md", "a")],
      [file("SKILL.md", "b"), file("same.md", "c"), file("kept.md", "d"), file("both.md", "e")],
      [file("SKILL.md", "f"), file("same.md", "c"), file("cut.md", "g"), file("both.md", "h")],
    ),
    {
      files: [["same.md", "c", false]],
      conflicts: [
        ["SKILL.md", "a", "b", "f", false],
        ["both.md", null, "e", "h", false],
        ["cut.md", "a", null, "g", false],
        ["kept.md", "a", "d", null, false],
      ],
    },
  );
});

test("whether a file can run is combined on its own, apart from what the file holds", () => {
  assert.deepEqual(
    planned(
      [file("run.sh", "a"), file("stop.sh", "a", true), file("edit.sh", "a")],
      [file("run.sh", "b"), file("stop.sh", "a", false), file("edit.sh", "c", true)],
      [file("run.sh", "a", true), file("stop.sh", "d", true), file("edit.sh", "e")],
    ),
    {
      files: [
        ["run.sh", "b", true],
        ["stop.sh", "d", false],
      ],
      conflicts: [["edit.sh", "a", "c", "e", true]],
    },
  );
});

test("a change to whether a file can run isn't lost when the other side removes the file", () => {
  assert.deepEqual(
    planned(
      [file("mine.sh", "a"), file("theirs.sh", "a", true)],
      [file("mine.sh", "a", true)],
      [file("theirs.sh", "a", false)],
    ),
    {
      files: [],
      conflicts: [
        ["mine.sh", "a", "a", null, true],
        ["theirs.sh", "a", null, "a", false],
      ],
    },
  );
});

test("a file both sides added waits for a choice when only one copy can run", () => {
  assert.deepEqual(
    planned(
      [],
      [file("cut.sh", "a"), file("same.sh", "c", true), file("both.sh", "d", true)],
      [file("cut.sh", "b", true), file("same.sh", "c"), file("both.sh", "d", true)],
    ),
    {
      files: [["both.sh", "d", true]],
      conflicts: [
        ["cut.sh", null, "a", "b", null],
        ["same.sh", null, "c", "c", null],
      ],
    },
  );
});

test("two sets of files are the same when every path, checksum and run flag matches", () => {
  const files = [file("SKILL.md", "a"), file("run.sh", "b", true)];

  assert.equal(hasSameFiles({ files }, { files: files.toReversed() }), true);
  assert.equal(
    hasSameFiles({ files }, { files: [file("SKILL.md", "a"), file("run.sh", "b")] }),
    false,
  );
  assert.equal(hasSameFiles({ files }, { files: [file("SKILL.md", "a")] }), false);
});
