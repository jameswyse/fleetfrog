import { assert, test } from "ubqtest";

import { foldersAbove, locateFile } from "./locateFile.ts";

const orchard = "remote:example.test/orchard";
const pond = "remote:example.test/pond";
const clone = { path: "/home/sam/orchard", repository: orchard };

const cases = [
  {
    name: "a file in a clone",
    path: "/home/sam/orchard/src/basket.ts",
    checkouts: [clone],
    started: [],
    located: { repository: orchard, inside: "src/basket.ts" },
  },
  {
    name: "a file in a clone kept inside another clone",
    path: "/home/sam/orchard/vendor/pond/src/basket.ts",
    checkouts: [clone, { path: "/home/sam/orchard/vendor/pond", repository: pond }],
    started: [clone],
    located: { repository: pond, inside: "src/basket.ts" },
  },
  {
    name: "a session that started in a folder of the clone",
    path: "/home/sam/orchard/packages/till/src/basket.ts",
    checkouts: [clone],
    started: [{ path: "/home/sam/orchard/packages/till", repository: orchard }],
    located: { repository: orchard, inside: "packages/till/src/basket.ts" },
  },
  {
    name: "a worktree that no longer exists, with a session in one of its folders",
    path: "/home/sam/.t3/worktrees/orchard/ripe/src/basket.ts",
    checkouts: [],
    started: [
      { path: "/home/sam/.t3/worktrees/orchard/ripe/src", repository: orchard },
      { path: "/home/sam/.t3/worktrees/orchard/ripe", repository: orchard },
    ],
    located: { repository: orchard, inside: "src/basket.ts" },
  },
  {
    name: "a worktree that no longer exists inside its clone",
    path: "/home/sam/orchard/.claude/worktrees/ripe/src/basket.ts",
    checkouts: [clone],
    started: [clone, { path: "/home/sam/orchard/.claude/worktrees/ripe", repository: orchard }],
    located: { repository: orchard, inside: "src/basket.ts" },
  },
  {
    name: "a folder whose name only starts like the clone's",
    path: "/home/sam/orchard-notes/basket.ts",
    checkouts: [clone],
    started: [clone],
    located: null,
  },
];

type Roots = readonly { readonly path: string; readonly repository: string }[];

const byPath = (roots: Roots) => new Map(roots.map(({ path, repository }) => [path, repository]));

for (const { name, path, located, checkouts, started } of cases) {
  test(`finds where in a repository a file is: ${name}`, () => {
    assert.deepEqual(
      locateFile(path, { checkouts: byPath(checkouts), started: byPath(started) }),
      located,
    );
  });
}

test("lists every folder that holds a file, without the file itself", () => {
  assert.deepEqual(foldersAbove("/home/sam/basket.ts"), ["/home", "/home/sam"]);
});
