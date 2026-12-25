import { assert, test } from "ubqtest";

import { buildName } from "./buildName.ts";

test("only a build that isn't a release names its commit", () => {
  assert.equal(buildName("1.2.0", "62ffe9baa"), "1.2.0 (62ffe9baa)");
  assert.equal(buildName("1.2.0", null), "1.2.0");
  assert.equal(buildName("1.2.0", undefined), "1.2.0");
});
