import { assert, describe, test } from "ubqtest";

import { checkoutWith, machine, mainGit } from "../actions/testActionTargets.ts";
import { planArchive } from "./archiveAvailability.ts";

const checkout = checkoutWith({ ...mainGit, worktrees: [] });

describe("planArchive", () => {
  test("refuses an Archive folder inside the checkout", () => {
    const plan = planArchive({
      machine: {
        ...machine,
        archiveFolder: "/home/dev/Projects/shop/Archive",
        archiveFolderStatus: "Folder",
      },
      checkout,
    });

    assert.deepEqual(plan, {
      _tag: "Blocked",
      reason: "The Archive folder is inside this checkout",
    });
  });

  test("needs another Archive folder when a file is at its path", () => {
    for (const archiveFolderStatus of ["Folder", "Missing", null] as const) {
      const plan = planArchive({
        machine: { ...machine, archiveFolder: "~/Archive", archiveFolderStatus },
        checkout,
      });

      assert.equal(plan._tag, "Ready");
    }

    const plan = planArchive({
      machine: {
        ...machine,
        archiveFolder: "~/Archive",
        archiveFolderStatus: "NotFolder",
      },
      checkout,
    });

    assert.deepEqual(plan, {
      _tag: "NeedsFolder",
      problem: "Something other than a folder is at this path",
    });
  });

  test("previews only the Present external linked worktrees that move", () => {
    const plan = planArchive({
      machine: { ...machine, archiveFolder: "~/Archive" },
      checkout: checkoutWith({
        ...mainGit,
        worktrees: [
          ...mainGit.worktrees,
          { path: "/home/dev/Projects/shop-broken", branch: "broken", state: "Broken" },
          { path: "/home/dev/Projects/shop-missing", branch: "missing", state: "Missing" },
        ],
      }),
    });

    assert.deepEqual(plan, {
      _tag: "Ready",
      destination: "/Users/dev/Archive/shop",
      worktrees: [
        { from: "/home/dev/Projects/shop-feature", to: "/Users/dev/Archive/shop-feature" },
        { from: "/home/dev/Projects/shop-orphan", to: "/Users/dev/Archive/shop-orphan" },
      ],
    });
  });
});
