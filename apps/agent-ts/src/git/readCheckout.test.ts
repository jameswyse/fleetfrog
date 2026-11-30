import { execFileSync } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect, Option } from "effect";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { inheritedEnvironment } from "../config/environment.ts";
import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { locateCheckout, readGitStatus } from "./readCheckout.ts";

function git(cwd: string, ...args: Array<string>) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...inheritedEnvironment(),
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
}

function createFixture(root: string) {
  const upstream = path.join(root, "upstream");
  const clone = path.join(root, "clone");

  git(root, "init", "-q", "-b", "main", upstream);
  writeFileSync(path.join(upstream, "readme.md"), "one\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "First");
  git(root, "clone", "-q", upstream, clone);
  writeFileSync(path.join(upstream, "readme.md"), "two\n");
  git(upstream, "commit", "-q", "-am", "Second upstream");

  writeFileSync(path.join(clone, "local.md"), "local\n");
  git(clone, "add", ".");
  git(clone, "commit", "-q", "-m", "Local work");
  git(clone, "fetch", "-q");

  writeFileSync(path.join(clone, "stashed.md"), "stash me\n");
  git(clone, "add", "stashed.md");
  git(clone, "stash", "push", "-q", "-m", "parked idea");

  renameSync(path.join(clone, "local.md"), path.join(clone, "renamed.md"));
  git(clone, "add", "-A");
  writeFileSync(path.join(clone, "readme.md"), "edited\n");
  writeFileSync(path.join(clone, "notes with spaces.txt"), "untracked\n");
  git(clone, "worktree", "add", "-q", "-b", "feature", path.join(root, "feature"));

  return {
    root,
    upstream,
    clone,
    rootCommit: git(clone, "rev-list", "--max-parents=0", "HEAD").trim(),
  };
}

describe("reading a checkout", () => {
  test(
    "reports branch tracking, changes, renames, untracked files and stashes",
    testEffect(() =>
      Effect.gen(function* () {
        const fixture = createFixture(yield* temporaryDirectory("fleetfrog-agent-"));
        const location = Option.getOrThrow(yield* locateCheckout(fixture.clone));
        const status = yield* readGitStatus(location);

        assert.deepEqual(location.identity, { _tag: "RootCommit", sha: fixture.rootCommit });
        assert.deepEqual(location.worktree, { _tag: "Main" });
        assert.equal(location.directoryName, "clone");
        assert.deepEqual(status.head, {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 1, behind: 1, gone: false },
        });
        assert.equal(status.lastCommit?.subject, "Local work");
        assert.deepEqual(status.changed.items, [
          { path: "readme.md", originalPath: null, staged: ".", unstaged: "M" },
          { path: "renamed.md", originalPath: "local.md", staged: "R", unstaged: "." },
        ]);
        assert.deepEqual(status.untracked, { items: ["notes with spaces.txt"], total: 1 });
        assert.deepEqual(status.stashes, {
          items: [
            {
              index: 0,
              message: "On main: parked idea",
              sha: git(fixture.clone, "rev-parse", "stash@{0}").trim(),
            },
          ],
          total: 1,
        });
        assert.deepEqual(
          status.branches.items.map(({ name }) => name),
          ["feature", "main"],
        );
        assert.notEqual(status.lastFetchedAt, null);
      }),
    ),
  );

  test(
    "tells merged, pushed and local-only branches apart",
    testEffect(() =>
      Effect.gen(function* () {
        const fixture = createFixture(yield* temporaryDirectory("fleetfrog-agent-"));

        git(fixture.clone, "branch", "old", "origin/main~1");

        const location = Option.getOrThrow(yield* locateCheckout(fixture.clone));
        const status = yield* readGitStatus(location);
        const tips = new Map(status.branches.items.map(({ name, tip }) => [name, tip]));

        assert.equal(status.defaultBranch, "main");
        assert.match(tips.get("old"), { merged: true, pushed: true, localCommits: 0 });
        assert.match(tips.get("main"), {
          subject: "Local work",
          merged: false,
          pushed: false,
          localCommits: 1,
        });
      }),
    ),
  );

  test(
    "identifies a linked worktree with its main checkout",
    testEffect(() =>
      Effect.gen(function* () {
        const fixture = createFixture(yield* temporaryDirectory("fleetfrog-agent-"));

        const location = Option.getOrThrow(
          yield* locateCheckout(path.join(fixture.root, "feature")),
        );

        assert.deepEqual(location.worktree, { _tag: "Linked", mainPath: fixture.clone });
        assert.equal(location.directoryName, "clone");
        assert.deepEqual(location.identity, { _tag: "RootCommit", sha: fixture.rootCommit });
      }),
    ),
  );

  test(
    "gives an unborn orphan worktree the identity of its main checkout",
    testEffect(() =>
      Effect.gen(function* () {
        const fixture = createFixture(yield* temporaryDirectory("fleetfrog-agent-"));
        const orphan = path.join(fixture.root, "orphan");

        git(fixture.clone, "worktree", "add", "-q", "--orphan", "-b", "scratch", orphan);

        const location = Option.getOrThrow(yield* locateCheckout(orphan));
        const status = yield* readGitStatus(location);

        assert.deepEqual(location.identity, { _tag: "RootCommit", sha: fixture.rootCommit });
        assert.deepEqual(status.head, { _tag: "Unborn", name: "scratch" });
        assert.notEqual(status.lastFetchedAt, null);
      }),
    ),
  );

  test(
    "uses a normalised origin URL when the remote is hosted",
    testEffect(() =>
      Effect.gen(function* () {
        const fixture = createFixture(yield* temporaryDirectory("fleetfrog-agent-"));

        git(fixture.clone, "remote", "set-url", "origin", "git@github.com:Acme/Shop.git");

        const location = Option.getOrThrow(yield* locateCheckout(fixture.clone));

        assert.deepEqual(location.identity, {
          _tag: "Remote",
          host: "github.com",
          path: "acme/shop",
        });
      }),
    ),
  );
});
