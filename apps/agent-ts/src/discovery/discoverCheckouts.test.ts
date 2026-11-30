import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { inheritedEnvironment } from "../config/environment.ts";
import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { discoverCheckouts } from "./discoverCheckouts.ts";

const gitEnvironment = { ...inheritedEnvironment(), GIT_CONFIG_GLOBAL: "/dev/null" };

function createRepository(directory: string) {
  mkdirSync(directory, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", directory], { env: gitEnvironment });
  writeFileSync(path.join(directory, "readme.md"), `${directory}\n`);
  execFileSync("git", ["-C", directory, "add", "."], { env: gitEnvironment });
  execFileSync(
    "git",
    [
      "-C",
      directory,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "-m",
      "Init",
    ],
    { env: gitEnvironment },
  );
}

describe("discoverCheckouts", () => {
  test(
    "finds repositories under the roots and their worktrees elsewhere, skipping hidden and dependency folders",
    testEffect(() =>
      Effect.gen(function* () {
        const home = yield* temporaryDirectory("fleetfrog-discovery-");
        const projects = path.join(home, "Projects");
        const shop = path.join(projects, "acme", "shop");
        const outsideWorktree = path.join(home, "worktrees", "shop-feature");

        createRepository(shop);
        createRepository(path.join(shop, "vendor", "nested"));
        createRepository(path.join(projects, "tools", "node_modules", "dependency"));
        createRepository(path.join(projects, ".cache", "hidden"));
        createRepository(path.join(projects, "a", "b", "c", "d", "e", "too-deep"));
        execFileSync(
          "git",
          ["-C", shop, "worktree", "add", "-q", "-b", "feature", outsideWorktree],
          { env: gitEnvironment },
        );

        const found = yield* discoverCheckouts({
          roots: [projects, path.join(home, "missing")],
          archiveFolder: null,
          projectFolders: [],
        });

        assert.deepEqual(
          found.map(({ path: checkoutPath }) => checkoutPath).toSorted(),
          [shop, outsideWorktree].toSorted(),
        );
      }),
    ),
  );

  test(
    "reports checkouts in an Archive folder inside a root as archived, not as projects",
    testEffect(() =>
      Effect.gen(function* () {
        const home = yield* temporaryDirectory("fleetfrog-discovery-");
        const projects = path.join(home, "Projects");
        const shop = path.join(projects, "shop");
        const archived = path.join(projects, "Archive", "old");

        createRepository(shop);
        createRepository(archived);

        const found = yield* discoverCheckouts({
          roots: [projects],
          archiveFolder: path.join(projects, "Archive"),
          projectFolders: [],
        });

        assert.deepEqual(
          new Map(found.map(({ path: checkoutPath, placement }) => [checkoutPath, placement._tag])),
          new Map([[archived, "Archive"] as const, [shop, "Projects"] as const]),
        );
      }),
    ),
  );
});
