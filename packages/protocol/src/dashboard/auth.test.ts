import { assert, describe, test } from "ubqtest";

import { localPath } from "./auth.ts";

describe("localPath", () => {
  test("keeps a path on this site", () => {
    assert.equal(localPath("/settings/users?tab=1#top"), "/settings/users?tab=1#top");
  });

  for (const redirect of [
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "/..//evil.example",
    "/a/..//evil.example",
    "/%2e%2e//evil.example",
    "/.//dashboard.invalid//evil.example",
    "/.//?tab=1",
    "https://evil.example/",
    "javascript:alert(1)",
  ]) {
    test(`sends ${JSON.stringify(redirect)} home instead of off-site`, () => {
      assert.equal(localPath(redirect), "/");
    });
  }

  test("sends a missing redirect home", () => {
    assert.equal(localPath(undefined), "/");
    assert.equal(localPath(null), "/");
  });
});
