import { DateTime } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";

import {
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
} from "../../actions/testActionTargets.ts";
import { batchId, button, live } from "../../cleanup/testCleanupDialog.ts";
import { revealSearch } from "../../overview/revealSearch.ts";
import { CleanUpPage, focusStep } from "./CleanUpPage.ts";
import { afterCleanup, MeasureCopies } from "./measureCopies.ts";
import { FollowCleanup } from "./ReviewRemoval.ts";

assert(machine.connection._tag === "Online");

const online = {
  ...machine,
  connection: {
    ...machine.connection,
    capabilities: {
      ...machine.connection.capabilities,
      measuresDiskUse: true,
      checksCleanup: true,
      clearsRebuildable: true,
    },
  },
};

test("one click selects finished worktrees and leaves main copies for manual selection", () => {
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
    route: AppRoute.CleanUp({ search: { machine: machine.id, show: "finished" } }),
  })
    .loaded(
      "hub",
      live({ ...fleet, machines: [online], repositories: [{ ...repository, checkouts }] }),
    )
    .click(button("Measure 1 machine"))
    .resolve(focusStep, { found: true })
    .resolve(MeasureCopies, {
      _tag: "Measured",
      machineId: machine.id,
      measuredAt,
      checkouts: sizes,
      incomplete: false,
    });

  const main = HtmlLocator.role("checkbox", { name: /shop/ });
  const tree = HtmlLocator.role("checkbox", { name: /feature/ });

  scene
    .keepPending(Router.PatchSearch)
    .expectMount(revealSearch({}))
    .click(button("Select 1 finished worktree"));
  assert(HtmlLocator.checked(scene.get(tree)));
  assert(!HtmlLocator.checked(scene.get(main)));
  scene.props({ route: AppRoute.CleanUp({ search: { show: "main" } }) });
  assert(!scene.query(tree));
  assert(scene.query(Locator.text("1 hidden by filters")));
  assert(!scene.query(HtmlLocator.role("button", { name: /shop.*1 selected/ })));
  assert(scene.query(button("Review 1 folder")));
  scene.click(main);
  assert(scene.query(button("Review 2 folders")));
  assert(scene.query(Locator.text("1 hidden by filters")));
  scene.props({ route: AppRoute.CleanUp({ search: {} }) });
  assert(HtmlLocator.checked(scene.get(tree)));
  assert(HtmlLocator.checked(scene.get(main)));

  scene.click(button("Clear build files")).click(button("Select 2 with files"));
  assert(HtmlLocator.checked(scene.get(main)));
  assert(HtmlLocator.checked(scene.get(tree)));

  scene
    .click(button("Remove folders"))
    .props({ route: AppRoute.CleanUp({ search: { show: "main" } }) });
  assert(!scene.query(button("Select 0 finished worktrees")));
});

test("an incomplete or failed scan offers a retry without using yesterday's sizes", () => {
  const scene = HtmlScene.start(CleanUpPage, {
    route: AppRoute.CleanUp({ search: { machine: machine.id } }),
  })
    .loaded("hub", live({ ...fleet, machines: [online], repositories: [repository] }))
    .click(button("Measure 1 machine"))
    .resolve(focusStep, { found: true })
    .resolve(MeasureCopies, {
      _tag: "Measured",
      machineId: machine.id,
      measuredAt: machine.pairedAt,
      checkouts: [],
      incomplete: true,
    })
    .keepPending(Router.PatchSearch)
    .expectMount(revealSearch({}));

  assert(scene.query(Locator.text("Scan incomplete")));
  assert(!scene.query(HtmlLocator.role("button", { name: /^Review/ })));
  scene
    .click(button("Try again"))
    .resolve(MeasureCopies, { _tag: "Failed", message: "Lost connection" });
  assert(scene.query(Locator.text("Lost connection")));
  assert(scene.query(button("Try again")));
  assert(!scene.query(Locator.text("0 folders")));
});

test("closing a running review follows removals until the list reflects the result", () => {
  const page = Story.start(CleanUpPage, { route: AppRoute.CleanUp({ search: {} }) })
    .loaded("hub", live({ ...fleet, machines: [online] }))
    .send({ _tag: "Started", ids: [machine.id] })
    .resolve(focusStep, { found: true })
    .keepPending(Router.PatchSearch)
    .resolve(MeasureCopies, {
      _tag: "Measured",
      machineId: machine.id,
      measuredAt: machine.pairedAt,
      incomplete: false,
      checkouts: ["kept", "removed"].map((path) => ({
        path,
        bytes: 1,
        rebuildableBytes: 0,
        changedAt: null,
        incomplete: false,
      })),
    })
    .send({ _tag: "ClosedReview", submitted: true, completed: [], watch: batchId })
    .resolve(focusStep, { found: true })
    .resolve(FollowCleanup, [{ machineId: machine.id, path: "removed", builds: false }]);

  const scan = page.model.scans[0]?.result;
  assert(scan?._tag === "Measured");
  assert.deepEqual(
    scan.checkouts.map((item) => item.path),
    ["kept"],
  );
});

test("returning from results drops successful removals and keeps skipped and cleared folders", () => {
  const base = {
    bytes: 100,
    privateBytes: 70,
    rebuildableBytes: 20,
    privateRebuildableBytes: 15,
    changedAt: null,
    incomplete: false,
  };

  const [scan] = afterCleanup(
    [
      {
        machineId: machine.id,
        elapsed: 1,
        skipped: [],
        result: {
          _tag: "Measured",
          machineId: machine.id,
          incomplete: false,
          measuredAt: machine.pairedAt,
          checkouts: ["removed", "kept", "cleared"].map((path) => ({ ...base, path })),
        },
      },
    ],
    [
      { machineId: machine.id, path: "removed", builds: false },
      { machineId: machine.id, path: "cleared", builds: true },
    ],
  );

  assert(scan?.result?._tag === "Measured");
  assert.deepEqual(
    scan.result.checkouts.map(({ path, bytes, privateBytes, rebuildableBytes }) => [
      path,
      bytes,
      privateBytes,
      rebuildableBytes,
    ]),
    [
      ["kept", 100, 70, 20],
      ["cleared", 80, 55, 0],
    ],
  );
});

test("a checkout outside the measured disk is listed separately from failures", () => {
  const scene = HtmlScene.start(CleanUpPage, {
    route: AppRoute.CleanUp({ search: { machine: machine.id } }),
  })
    .loaded("hub", live({ ...fleet, machines: [online], repositories: [repository] }))
    .click(button("Measure 1 machine"))
    .resolve(focusStep, { found: true })
    .resolve(MeasureCopies, {
      _tag: "Measured",
      machineId: machine.id,
      measuredAt: machine.pairedAt,
      checkouts: [],
      incomplete: false,
    })
    .keepPending(Router.PatchSearch)
    .expectMount(revealSearch({}));

  assert(scene.query(Locator.text("2 skipped")));
  assert(!scene.query(button("Try again")));
  assert(!scene.query(Locator.text("0 folders")));
  assert(scene.query(button("Back to Measure")));
});
