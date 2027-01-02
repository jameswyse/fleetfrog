import { assert, describe, test } from "ubqtest";

import { skillsInArchive } from "./skillsInArchive.ts";

import type { ArchiveEntry } from "./githubArchive.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const file = (path: string, text = "x", executable = false): ArchiveEntry => ({
  path,
  kind: "file",
  size: bytes(text).length,
  executable,
  target: null,
  data: bytes(text),
});

const link = (path: string, target: string): ArchiveEntry => ({
  path,
  kind: "link",
  size: 0,
  executable: false,
  target,
  data: null,
});

const entry = (name: string, description = `Use when you ${name}.`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nHow to ${name}.\n`;

const found = (entries: readonly ArchiveEntry[]) =>
  skillsInArchive("orchard/tools", entries).map(({ files, ...skill }) => ({
    ...skill,
    files: files.map(({ path, from }) => [path, from.path]),
  }));

describe("finding skills in a repository", () => {
  test("every folder with a SKILL.md is a skill, with the files beneath it", () => {
    assert.deepEqual(
      found([
        file("README.md"),
        file("skills/prune/SKILL.md", entry("prune")),
        file("skills/prune/scripts/cut.sh", "#!/bin/sh\n", true),
        file("skills/graft/SKILL.md", entry("graft")),
      ]),
      [
        {
          path: "skills/prune",
          name: "prune",
          description: "Use when you prune.",
          files: [
            ["SKILL.md", "skills/prune/SKILL.md"],
            ["scripts/cut.sh", "skills/prune/scripts/cut.sh"],
          ],
          size: 78,
          problem: null,
        },
        {
          path: "skills/graft",
          name: "graft",
          description: "Use when you graft.",
          files: [["SKILL.md", "skills/graft/SKILL.md"]],
          size: 68,
          problem: null,
        },
      ],
    );
  });

  test("a skill at the top takes the repository's name and leaves out the skills inside it", () => {
    assert.match(
      found([
        file("SKILL.md", entry("Orchard Tools")),
        file("notes.md"),
        file("extra/sow/SKILL.md", entry("sow")),
      ]),
      [
        {
          path: "",
          name: "tools",
          files: [
            ["SKILL.md", "SKILL.md"],
            ["notes.md", "notes.md"],
          ],
          problem: null,
        },
        { path: "extra/sow", name: "sow", problem: null },
      ],
    );
  });

  test("a link is copied as the file or folder it points to", () => {
    assert.match(
      found([
        file("shared/soil.md", "loam"),
        file("shared/tools/spade.sh", "dig", true),
        link("shared/tools/again.md", "../soil.md"),
        file("skills/sow/SKILL.md", entry("sow")),
        link("skills/sow/soil.md", "../../shared/soil.md"),
        link("skills/sow/tools", "../../shared/tools"),
      ]),
      [
        {
          name: "sow",
          files: [
            ["SKILL.md", "skills/sow/SKILL.md"],
            ["soil.md", "shared/soil.md"],
            ["tools/again.md", "shared/soil.md"],
            ["tools/spade.sh", "shared/tools/spade.sh"],
          ],
          size: 73,
          problem: null,
        },
      ],
    );
  });

  for (const [target, problem] of [
    ["../../../elsewhere.md", "skills/sow/extra links to a file outside the repository."],
    ["/etc/passwd", "skills/sow/extra links to a file outside the repository."],
    [
      "missing.md",
      "skills/sow/extra links to skills/sow/missing.md, which isn’t in the repository.",
    ],
    ["extra", "skills/sow/extra is a link that never reaches a file."],
    [".", "skills/sow/extra links to a folder that contains it."],
    ["../sow", "skills/sow/extra links to a folder that contains it."],
    [
      "SKILL.md/more",
      "skills/sow/extra links to skills/sow/SKILL.md/more, which isn’t in the repository.",
    ],
  ] as const) {
    test(`a link to ${target} stops the skill`, () => {
      assert.match(
        found([file("skills/sow/SKILL.md", entry("sow")), link("skills/sow/extra", target)]),
        [{ name: "sow", files: [], problem }],
      );
    });
  }

  test("a skill that can't be stored says why", () => {
    const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 9\n";

    const problems = found([
      file("a/SKILL.md", "No frontmatter."),
      file("My Skill/SKILL.md", entry("My Skill")),
      file("c/SKILL.md", entry("big")),
      file("c/model.bin", pointer),
      file("d/SKILL.md", entry("odd")),
      file("d/.git/config"),
      { ...file("e/SKILL.md", entry("special")), kind: "file" },
      { ...link("e/device", "x"), kind: "other", target: null },
    ]).map(({ name, problem }) => [name, problem]);

    assert.deepEqual(problems, [
      ["a", "SKILL.md doesn’t start with a name and description between --- lines."],
      [
        "My Skill",
        "Its name, My Skill, can’t be used. A name has lowercase letters, numbers and single hyphens.",
      ],
      ["big", "model.bin is stored with Git LFS, which FleetFrog can’t read."],
      ["odd", "FleetFrog can’t store a file at .git/config."],
      ["e", "e/device isn’t a file, a folder or a link, so it can’t be copied."],
    ]);
  });

  test("a link through a linked folder is followed the way a disk would", () => {
    assert.match(
      found([
        file("guide.md", "the wrong guide"),
        file("shared/guide.md", "the right guide"),
        file("shared/docs/deep.md", "deep"),
        link("common", "shared/docs"),
        file("sow/SKILL.md", entry("sow")),
        link("sow/guide.md", "../common/../guide.md"),
        link("sow/deep.md", "../common/deep.md"),
      ]),
      [
        {
          name: "sow",
          files: [
            ["SKILL.md", "sow/SKILL.md"],
            ["deep.md", "shared/docs/deep.md"],
            ["guide.md", "shared/guide.md"],
          ],
          problem: null,
        },
      ],
    );
  });

  test("a SKILL.md over 1 MB, or files that differ only by case, stop the skill", () => {
    assert.match(
      found([
        { ...file("big/SKILL.md", entry("big")), size: 1_000_001, data: null },
        file("twins/SKILL.md", entry("twins")),
        file("twins/Notes.md"),
        file("twins/notes.md"),
        file("clash/SKILL.md", entry("clash")),
        file("clash/Docs"),
        file("clash/docs/a.md"),
      ]),
      [
        { problem: "SKILL.md is over 1 MB, which is more than FleetFrog imports." },
        {
          name: "twins",
          problem:
            "Two of its files have the same path, or a file and a folder do. Upper and lower case count as the same.",
        },
        {
          name: "clash",
          problem:
            "Two of its files have the same path, or a file and a folder do. Upper and lower case count as the same.",
        },
      ],
    );
  });

  test("links that fan out stop at the most a skill can hold instead of being followed to the end", () => {
    const levels = Array.from({ length: 12 }, (_, level) =>
      Array.from({ length: 10 }, (__, index) => link(`d${level}/l${index}`, `../d${level + 1}`)),
    ).flat();

    assert.match(
      found([
        file("sow/SKILL.md", entry("sow")),
        ...Array.from({ length: 10 }, (_, index) => link(`sow/l${index}`, "../d0")),
        ...levels,
        file("d12/leaf.md"),
      ]),
      [{ name: "sow", files: [], problem: "It has over 512 files, the most a skill can hold." }],
    );
  });

  test("a skill whose links take too long to follow stops, and so does a repository full of them", () => {
    const winding = (turns: number) => `${"x/../".repeat(turns)}leaf.md`;

    const skills = found(
      Array.from({ length: 14 }, (_, index) => [
        file(`s${index}/SKILL.md`, entry(`s${index}`)),
        file(`s${index}/x/leaf.md`),
        file(`s${index}/leaf.md`),
        link(`s${index}/winding.md`, winding(index === 0 ? 27_000 : 9_000)),
      ]).flat(),
    ).map(({ problem }) => problem);

    const stopped = "Its links lead to more files and folders than FleetFrog follows.";

    assert.deepEqual(skills, [
      stopped,
      ...Array.from({ length: 9 }, () => null),
      ...Array.from({ length: 4 }, () => stopped),
    ]);
  });

  test("a skill with too many files or too much in them says so", () => {
    const many = Array.from({ length: 513 }, (_, index) => file(`many/notes/${index}.md`));
    const heavy = { ...file("heavy/data.bin"), size: 16 * 1024 * 1024 };

    assert.match(
      found([
        file("many/SKILL.md", entry("many")),
        ...many,
        file("heavy/SKILL.md", entry("heavy")),
        heavy,
      ]),
      [
        { problem: "It has over 512 files, the most a skill can hold." },
        { problem: "It’s over 16 MiB, the most a skill can hold." },
      ],
    );
  });
  test("a link that names a folder with a trailing slash or dot doesn't copy a file", () => {
    const problems = ["../doc/", "../doc//", "../doc/."].map(
      (target) =>
        found([file("doc"), file("sow/SKILL.md", entry("sow")), link("sow/notes", target)])[0]
          ?.problem,
    );

    assert.deepEqual(problems, [
      "sow/notes links to doc, which isn’t in the repository.",
      "sow/notes links to doc, which isn’t in the repository.",
      "sow/notes links to doc, which isn’t in the repository.",
    ]);
  });

  test("two files at one path in the repository stop the skill that holds them", () => {
    assert.match(
      found([
        file("sow/SKILL.md", entry("sow")),
        file("sow/seeds.md", "beans"),
        file("sow/seeds.md", "peas"),
        file("graft/SKILL.md", entry("graft")),
      ]),
      [
        {
          name: "sow",
          problem:
            "The repository has two files at sow/seeds.md, so FleetFrog can’t tell which to copy.",
        },
        { name: "graft", problem: null },
      ],
    );
  });

  test("skills that share one linked SKILL.md each take its description", () => {
    assert.match(
      found([
        file("shared.md", entry("Shared Guide", "Use when you plant.")),
        link("sow/SKILL.md", "../shared.md"),
        link("graft/SKILL.md", "../shared.md"),
      ]),
      [
        { name: "sow", description: "Use when you plant.", problem: null },
        { name: "graft", description: "Use when you plant.", problem: null },
      ],
    );
  });
});
