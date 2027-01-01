import { DateTime, Effect, Exit } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { RunId, type BatchDetail } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
} from "../../actions/testActionTargets.ts";
import { batchId, button, connectedFleet, live } from "../../cleanup/testCleanupDialog.ts";
import { clean } from "../../cleanup/testInspections.ts";
import { revealSearch } from "../../overview/revealSearch.ts";
import { CleanUpPage, focusStep } from "./CleanUpPage.ts";
import { afterCleanup, MeasureCopies } from "./measureCopies.ts";
import { PackageCaches } from "./PackageCaches.ts";

import type { CopyScan } from "@fleetfrog/protocol/domain/diskUse";
import type { InspectionResult } from "@fleetfrog/protocol/domain/trash";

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

function folders() {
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

  return {
    snapshot: { ...fleet, machines: [online], repositories: [{ ...repository, checkouts }] },
    sizes,
    measuredAt,
  };
}

test("one click selects finished worktrees and leaves main copies for manual selection", () => {
  const { snapshot, sizes, measuredAt } = folders();

  const scene = HtmlScene.start(CleanUpPage, {
    route: AppRoute.CleanUp({ search: { machine: machine.id, show: "finished" } }),
  })
    .loaded("hub", live(snapshot))
    .expectMount(keepTabInView({ current: "Clean up" }))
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
    .expectMount(keepTabInView({ current: "Clean up" }))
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

test("cleanup drops removed copies, keeps skipped ones and subtracts the remaining build folders", () => {
  const [original] = folders().sizes;
  assert(original);

  const base = {
    ...original,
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
      { machineId: machine.id, path: "removed", target: original.cleanup, folders: [] },
      {
        machineId: machine.id,
        path: "cleared",
        target: original.cleanup,
        folders: [...original.rebuildableFolders, { path: "dist", stamp: "other" }],
      },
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
    .expectMount(keepTabInView({ current: "Clean up" }))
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
  assert(
    scene.query(Locator.inside(Locator.attr("aria-label", "Clean up"), button("Back to Measure"))),
  );
});

const chooseBuilds = Effect.gen(function* () {
  const { snapshot, sizes, measuredAt } = folders();
  const { context, next, write } = yield* connectedFleet(snapshot);

  const play = yield* HtmlPlay.make(CleanUpPage, {
    route: AppRoute.CleanUp({ search: { machine: machine.id } }),
  }).pipe(
    Effect.provide(Router.PatchSearch.toLayer(() => Effect.succeed("navigated" as const))),
    Effect.provide(context),
  );

  const reply = Effect.fnUntraced(function* (
    tag: "StartBatch" | "InspectCheckout" | "MeasureCopies",
    value: CopyScan | InspectionResult | { batchId: typeof batchId },
  ) {
    const request = yield* next;
    assert.equal(request.tag, tag);
    yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.succeed(value) });
    yield* TestHost.settle.pipe(Effect.provide(context));
  });

  const measurement = {
    _tag: "Measured" as const,
    machineId: machine.id,
    measuredAt,
    incomplete: false,
    checkouts: sizes,
  };

  yield* play.click(button("Measure 1 machine"));
  yield* reply("MeasureCopies", measurement);
  yield* play.click(button("Clear build files"));
  const main = HtmlLocator.role("checkbox", { name: /shop/ });

  return { play, main, reply, write, next, measurement, context };
});

test(
  "Clear returns keyboard focus to the last selected folder",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, main } = yield* chooseBuilds;
      yield* play.click(HtmlLocator.role("checkbox", { name: /feature/ }));
      yield* play.click(main);
      yield* play.focus(button("Clear"));
      yield* play.click(button("Clear"));
      yield* play.expect(main).toBeFocused();
    }),
  ),
);

function clearedBuildFiles(startedAt: DateTime.Utc, finishedAt: DateTime.Utc): BatchDetail {
  const path = "/src/shop";

  return {
    batch: {
      id: batchId,
      kind: "CleanUp",
      scope: { _tag: "Machine", machineName: "studio" },
      requestedAt: startedAt,
      finishedAt,
      counts: {
        Queued: 0,
        Running: 0,
        Succeeded: 1,
        Failed: 0,
        Skipped: 0,
        Cancelled: 0,
        Interrupted: 0,
        MachineOffline: 0,
      },
      machineNames: ["studio"],
      requestedBy: null,
    },
    runs: [
      {
        output: [],
        run: {
          id: RunId.make("aaaaaaaa-0000-4000-8000-000000000079"),
          batchId,
          machineName: "studio",
          repositoryKey: repository.key,
          repositoryName: "shop",
          machineId: machine.id,
          path,
          request: {
            _tag: "ClearRebuildable",
            path,
            folders: [{ path: "target", stamp: "build" }],
          },
          state: {
            _tag: "Finished",
            startedAt,
            finishedAt,
            outcome: { _tag: "Succeeded", result: { _tag: "RebuildableCleared" } },
          },
        },
      },
    ],
  };
}

for (const timing of ["before", "after"] as const) {
  test(
    `deleted files disappear when the rescan arrives ${timing} the cleanup result`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, main, reply, write, next, measurement, context } = yield* chooseBuilds;
        yield* play.click(main);
        yield* play.click(button("Review 1 folder"));
        yield* reply("InspectCheckout", { _tag: "Inspected", inspection: clean });
        yield* play.click(button("Delete 1 build folder"));
        yield* reply("StartBatch", { batchId });
        assert.equal((yield* next).tag, "WatchBatch");
        yield* play.click(button("Close"));
        const watch = yield* next;
        assert.equal(watch.tag, "WatchBatch");
        yield* play.click(button("Rescan"));
        const measuredAt = DateTime.add(measurement.measuredAt, { seconds: 1 });
        const rescan = reply("MeasureCopies", { ...measurement, measuredAt });

        if (timing === "before") {
          yield* rescan;
          yield* play.expect(main).toBeDisabled(false);
        }

        const finishedAt = DateTime.add(measuredAt, { seconds: 1 });
        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: watch.id,
          values: [clearedBuildFiles(measurement.measuredAt, finishedAt)],
        });
        yield* TestHost.settle.pipe(Effect.provide(context));

        if (timing === "after") {
          yield* rescan;
        }

        yield* play.expect(main).toBeDisabled();
      }),
    ),
  );
}

test("a finished cleanup leaves rebuilt files from a newer scan alone", () => {
  const { sizes, measuredAt } = folders();
  const [use] = sizes;
  assert(use);

  const rebuilt = { ...use, rebuildableFolders: [{ path: "target", stamp: "rebuilt" }] };

  const result = {
    _tag: "Measured" as const,
    machineId: machine.id,
    incomplete: false,
    measuredAt,
    checkouts: [rebuilt],
  };

  const [scan] = afterCleanup(
    [{ machineId: machine.id, result, elapsed: 1, skipped: [] }],
    [
      {
        machineId: machine.id,
        path: use.path,
        target: use.cleanup,
        folders: use.rebuildableFolders,
      },
    ],
  );

  assert.deepEqual(scan?.result, result);
});

test("package caches distinguish matching machine names and respect Show repos", () => {
  const { snapshot, sizes, measuredAt } = folders();

  for (const repositories of [true, false]) {
    const host = {
      ...online,
      connection: {
        ...online.connection,
        capabilities: {
          ...online.connection.capabilities,
          cleansPackageCaches: true,
          permissions: { repositories },
        },
      },
    };

    const scene = HtmlScene.start(CleanUpPage, {
      route: AppRoute.CleanUp({ search: { machine: machine.id } }),
    })
      .loaded(
        "hub",
        live({
          ...snapshot,
          machines: [host, { ...host, id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000") }],
        }),
      )
      .expectMount(keepTabInView({ current: "Clean up" }))
      .click(button("Measure 1 machine"))
      .resolve(focusStep, { found: true })
      .resolve(MeasureCopies, {
        _tag: "Measured",
        machineId: machine.id,
        measuredAt,
        checkouts: sizes,
        incomplete: false,
      });

    assert.equal(Boolean(scene.query(button("Package caches"))), repositories);

    if (repositories) {
      scene
        .keepPending(Router.PatchSearch)
        .expectMount(revealSearch({}))
        .click(button("Package caches"));
      assert.deepEqual(Scene.children(scene.view, PackageCaches)[0]?.props, {
        hosts: [{ machine: machine.id, name: "studio (aaaa)" }],
      });
    }
  }
});
