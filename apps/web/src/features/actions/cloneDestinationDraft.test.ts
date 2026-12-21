import { assert, describe, test } from "ubqtest";

import { draftFromSuggestion, draftPath } from "./cloneDestinationDraft.ts";

const machine = {
  info: { homeDirectory: "/home/me" },
  discoveryRoots: [{ path: "~/Projects/" }, { path: "/srv/code" }],
};

describe("draftFromSuggestion", () => {
  test("splits a suggestion at its repository folder when one is written with ~ and one in full", () => {
    assert.deepEqual(
      draftFromSuggestion({
        machine,
        suggestion: { destination: "/home/me/Projects/legacy/app", root: { path: "~/Projects/" } },
        repositoryName: "app",
      }),
      { root: "~/Projects/", name: "legacy/app" },
    );
    assert.deepEqual(
      draftFromSuggestion({
        machine,
        suggestion: { destination: "~/code/app", root: { path: "/home/me/code" } },
        repositoryName: "app",
      }),
      { root: "/home/me/code", name: "app" },
    );
  });

  test("starts in the first repository folder, named after the repository, without a suggestion", () => {
    assert.deepEqual(draftFromSuggestion({ machine, suggestion: null, repositoryName: "app" }), {
      root: "~/Projects/",
      name: "app",
    });
  });
});

describe("draftPath", () => {
  test("joins the folder and name with one slash, ignoring stray slashes and spaces", () => {
    assert.equal(
      draftPath({ root: "~/Projects/", name: " /legacy/app " }),
      "~/Projects/legacy/app",
    );
    assert.equal(draftPath({ root: "/srv/code", name: "app" }), "/srv/code/app");
  });
});
