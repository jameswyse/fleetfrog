import { Option } from "effect";
import { assert, describe, test } from "ubqtest";

import { cloneableUrl, remoteIdentity } from "./remoteIdentity.ts";

describe("remoteIdentity", () => {
  for (const url of [
    "git@github.com:Acme/Shop.git",
    "github.com:acme/shop",
    "https://github.com/acme/shop",
    "https://user:secret@GitHub.com/acme/shop.git/",
    "ssh://git@github.com:22/acme/shop.git",
  ]) {
    test(`treats ${url} as github.com/acme/shop`, () => {
      assert.deepEqual(
        remoteIdentity(url),
        Option.some({ _tag: "Remote", host: "github.com", path: "acme/shop" }),
      );
    });
  }

  test("keeps nested group paths", () => {
    assert.deepEqual(
      remoteIdentity("git@gitlab.com:group/sub/project.git"),
      Option.some({ _tag: "Remote", host: "gitlab.com", path: "group/sub/project" }),
    );
  });

  for (const url of ["/srv/git/shop.git", "../shop", "file:///srv/git/shop.git"]) {
    test(`has no remote identity for the local path ${url}`, () => {
      assert.deepEqual(remoteIdentity(url), Option.none());
    });
  }
});

describe("cloneableUrl", () => {
  for (const [url, shared] of [
    ["git@github.com:acme/shop.git", "git@github.com:acme/shop.git"],
    ["https://user:token@github.com/acme/shop.git", "https://github.com/acme/shop.git"],
    ["ssh://git:secret@github.com:22/acme/shop.git", "ssh://git@github.com:22/acme/shop.git"],
  ] as const) {
    test(`shares ${url} as ${shared}`, () => {
      assert.deepEqual(cloneableUrl(url), Option.some(shared));
    });
  }

  for (const url of [
    "/srv/git/shop.git",
    "file:///srv/git/shop.git",
    "git://github.com/acme/shop.git",
    "http://github.com/acme/shop.git",
    "ext::sh -c touch% /tmp/pwned",
    "-uhttps://github.com/acme/shop.git",
    "git@-oProxyCommand=touch:acme/shop",
    "git@github.com:acme/shop://nested",
    "https://github.com/acme/shop.git\n--upload-pack=touch",
  ]) {
    test(`refuses ${url}`, () => {
      assert.deepEqual(cloneableUrl(url), Option.none());
    });
  }
});
