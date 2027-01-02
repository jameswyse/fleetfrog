import { assert, test } from "ubqtest";

import { repositoryFrom } from "./repositoryAddress.ts";

test("a repository can be typed as owner/name or pasted as its address", () => {
  for (const typed of [
    "orchard/tools",
    "  orchard/tools ",
    "https://github.com/orchard/tools",
    "https://github.com/orchard/tools.git",
    "github.com/orchard/tools/tree/main/skills/prune",
    "https://www.github.com/orchard/tools?tab=readme-ov-file#skills",
    "git@github.com:orchard/tools.git",
  ]) {
    assert.equal(repositoryFrom(typed), "orchard/tools", typed);
  }
});

test("text that doesn't name a GitHub repository is refused", () => {
  for (const typed of ["", "orchard", "orchard/", "https://example.test/orchard/tools", "a b/c"]) {
    assert.equal(repositoryFrom(typed), null, typed);
  }
});
