import { assert, describe, test } from "ubqtest";

import { cleanUpCheck, cleanUpLosses } from "./worktreeCleanUp.ts";

import type { WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

import type { FinishedWorktree } from "./worktreeCleanUp.ts";

const main = "/Users/dev/Projects/shop";

const header: FinishedWorktree = {
  mainPath: main,
  path: "/Users/dev/wt/header",
  branch: "fix/header",
  sha: "f1",
};

const clean: WorktreeInspection = {
  fingerprint: "fp",
  path: header.path,
  missing: null,
  branch: header.branch,
  sha: header.sha,
  locked: null,
  changedFiles: 0,
  untrackedFiles: 0,
  unreachableCommits: 0,
  nestedRepository: null,
  ignored: { items: [], total: 0 },
  caches: [],
};

function ready(changes: Partial<WorktreeInspection>) {
  return { _tag: "Ready", inspection: { ...clean, ...changes } } as const;
}

describe("cleanUpCheck", () => {
  test("removes a clean worktree still on its finished branch", () => {
    assert.deepEqual(cleanUpCheck({ worktree: header, inspection: ready({}), finished: true }), {
      _tag: "Removable",
      inspection: clean,
    });
  });

  test("keeps a worktree that moved to another branch, gained changes, is locked or lost its disk", () => {
    const kept = [
      { sha: "new-commit" },
      { branch: "feat/other" },
      { branch: null },
      { untrackedFiles: 1 },
      { locked: "" },
      { missing: { parentMissing: true } },
    ].map(
      (changes) =>
        cleanUpCheck({
          worktree: header,
          inspection: ready(changes),
          finished: true,
        })._tag,
    );

    assert.deepEqual(kept, ["Kept", "Kept", "Kept", "Kept", "Kept", "Kept"]);
  });

  test("keeps a worktree that stopped being finished after the dialog opened", () => {
    assert.equal(
      cleanUpCheck({ worktree: header, inspection: ready({}), finished: false })._tag,
      "Kept",
    );
  });
});

describe("cleanUpLosses", () => {
  test("names the ignored files and caches the folder takes with it", () => {
    const losses = cleanUpLosses({
      ...clean,
      ignored: { items: [{ path: "config/.env", sizeBytes: 10 }], total: 1 },
      caches: [{ path: "web/node_modules", sizeBytes: 10 }],
    });

    assert.contains(losses, ".env");
    assert.contains(losses, "node_modules");
    assert.notContains(losses, "config/");
  });
});

test("Clean up keeps a finished worktree and identifies the nested repository", () => {
  const nestedRepository = "/shop/topic/vendor/inner";

  const check = cleanUpCheck({
    worktree: header,
    inspection: ready({ nestedRepository }),
    finished: true,
  });

  assert(check._tag === "Kept");
  assert(check.reason.includes(nestedRepository));
});
