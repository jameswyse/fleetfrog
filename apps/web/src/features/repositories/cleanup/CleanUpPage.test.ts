import { DateTime } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";

import {
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
} from "../../actions/testActionTargets.ts";
import { button, live } from "../../cleanup/testCleanupDialog.ts";
import { revealSearch } from "../../overview/revealSearch.ts";
import { CleanUpPage } from "./CleanUpPage.ts";

test("one click selects finished worktrees and leaves main copies for manual selection", () => {
  assert(machine.connection._tag === "Online");

  const online = {
    ...machine,
    connection: {
      ...machine.connection,
      capabilities: {
        ...machine.connection.capabilities,
        checksCleanup: true,
        clearsRebuildable: true,
      },
    },
  };

  const measuredAt = machine.pairedAt;

  const git = {
    ...mainGit,
    worktrees: [],
    lastCommit: { sha: "abc", subject: "first", committedAt: measuredAt },
  };

  const copies = [
    checkoutWith(git, "/src/shop"),
    checkoutWith(git, "/src/feature", { _tag: "Linked", mainPath: "/other/shop" }),
  ];

  const checkouts = copies.map((checkout) => ({ machineId: machine.id, checkout }));

  const sizes = copies.map(({ path }) => ({
    path,
    bytes: 5000,
    rebuildableBytes: 2000,
    rebuildableFolders: [{ path: "target", stamp: "build" }],
    changedAt: DateTime.subtract(measuredAt, { days: 7 }),
    incomplete: false,
    cleanup: {
      repositoryKey: repository.key,
      folderId: path,
      buildStamp: "build",
      branch: "current",
      commit: "abc",
    },
  }));

  const scene = HtmlScene.start(CleanUpPage, {
    route: AppRoute.CleanUp({ search: { show: "finished" } }),
  })
    .loaded(
      "hub",
      live({ ...fleet, machines: [online], repositories: [{ ...repository, checkouts }] }),
    )
    .loaded("sizes", {
      _tag: "Ready",
      value: [{ machineId: machine.id, measuredAt, checkouts: sizes }],
    });

  const main = HtmlLocator.role("checkbox", { name: /shop/ });
  const tree = HtmlLocator.role("checkbox", { name: /feature/ });

  scene.expectMount(revealSearch({})).click(button("Select 1 finished worktree"));
  assert(HtmlLocator.checked(scene.get(tree)));
  assert(!HtmlLocator.checked(scene.get(main)));
  scene.click(main);
  assert(HtmlLocator.checked(scene.get(main)));

  scene.click(button("Clear rebuildable files")).click(button("Select 2 with files"));
  assert(HtmlLocator.checked(scene.get(main)));
  assert(HtmlLocator.checked(scene.get(tree)));

  scene
    .click(button("Remove folders"))
    .props({ route: AppRoute.CleanUp({ search: { show: "main" } }) });
  assert.equal(scene.get(button("Select 0 finished worktrees")).attrs?.disabled, "");
});
