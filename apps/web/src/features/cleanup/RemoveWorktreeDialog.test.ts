import { Effect, Exit, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { machine } from "../actions/testActionTargets.ts";
import { InspectCheckout } from "./InspectCheckout.ts";
import { RemoveWorktreeDialog } from "./RemoveWorktreeDialog.ts";
import { button, batchId, connectedHub, pressEscape } from "./testCleanupDialog.ts";
import { clean, inspected, removal, worktree } from "./testInspections.ts";

const props = {
  machine,
  worktree: worktree.path,
  mainPath: worktree.mainPath,
};

const session = {
  _tag: "Open",
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
} as const;

const remove = button("Remove worktree");
const discard = HtmlLocator.role("radio", { name: /Discard them/ });

const dirty = {
  ...inspected,
  changedFiles: 1,
  untrackedFiles: 2,
  ignored: { total: 6, items: [{ path: "settings", sizeBytes: 12 }] },
};

test("worktree changes default to stash and discarding requires a permitted choice", () => {
  const scene = HtmlScene.start(RemoveWorktreeDialog, props).loaded("session", session);
  assert.equal(scene.query(remove), undefined);
  scene.resolve(InspectCheckout, { _tag: "WorktreeInspected", inspection: dirty });
  assert(HtmlLocator.checked(scene.get(HtmlLocator.role("radio", { name: /Stash them/ }))));

  for (const text of [
    "1 changed file and 2 untracked files",
    "6 ignored files or folders",
    "settings",
    "and 1 more",
    "another worktree of this clone",
    "git stash pop",
  ]) {
    assert(scene.query(Locator.text(text)));
  }

  scene
    .click(remove)
    .expectExact(startBatch({ _tag: "Targeted", runs: [removal] }))
    .fail(StartBatch, new HubRequestFailed({ message: "Busy" }));
  assert(scene.query(Locator.text("Busy")));
  scene.click(discard);
  assert(scene.query(Locator.text("Discarded changes go to the Trash")));
  const confirm = button("Discard changes and remove");
  scene.loaded("session", { _tag: "Loading" });
  assert.equal(scene.get(confirm).attrs?.disabled, "");
  scene
    .loaded("session", session)
    .click(confirm)
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [{ ...removal, request: { ...removal.request, discardChanges: true } }],
      }),
    )
    .resolve(StartBatch, batchId)
    .emitted(ActionEvents.Started({ batchId }));
});

test("missing folders, detached commits and locks each explain what removal does", () => {
  for (const [inspection, warning] of [
    [{ ...inspected, missing: { parentMissing: true } }, "disk that isn't connected"],
    [{ ...inspected, missing: { parentMissing: false } }, "only removes Git's record"],
    [{ ...inspected, branch: null, unreachableCommits: 2 }, "2 commits"],
    [{ ...inspected, locked: "deploying" }, "deploying"],
  ] as const) {
    const scene = HtmlScene.start(RemoveWorktreeDialog, props)
      .loaded("session", session)
      .resolve(InspectCheckout, {
        _tag: "WorktreeInspected",
        inspection,
      });

    assert(scene.query(Locator.text(warning)));
    scene.click(button("Cancel")).emitted(ActionEvents.Closed());
  }
});

test("an inspection for a whole checkout cannot authorise a worktree removal", () => {
  const scene = HtmlScene.start(RemoveWorktreeDialog, props)
    .loaded("session", session)
    .resolve(InspectCheckout, {
      _tag: "Inspected",
      inspection: clean,
    });

  assert(scene.query(Locator.text("wrong thing")));
  assert.equal(scene.query(remove), undefined);
});

test(
  "discard is available when the inspection finds changes",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, next, write } = yield* connectedHub;

      const play = yield* HtmlPlay.make(RemoveWorktreeDialog, {
        ...props,
      }).pipe(
        Effect.provide(
          Layer.merge(layer, CurrentSession.toLayer(Effect.succeed(() => Stream.make(session)))),
        ),
      );

      const check = yield* next;
      assert.deepEqual(check.payload, {
        machineId: machine.id,
        path: worktree.mainPath,
        worktree: worktree.path,
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: check.id,
        exit: Exit.succeed({ _tag: "WorktreeInspected", inspection: dirty }),
      });
      yield* TestHost.settle;
      assert.equal(play.root.get(discard).attrs?.disabled, undefined);
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [ActionEvents.Closed()]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a nested repository blocks removal even when the worktree is locked", () => {
  const nestedRepository = "/shop/topic/vendor/inner";
  const scene = HtmlScene.start(RemoveWorktreeDialog, props).loaded("session", session);
  scene.resolve(InspectCheckout, {
    _tag: "WorktreeInspected",
    inspection: { ...inspected, locked: "", nestedRepository },
  });
  assert(scene.query(Locator.text(nestedRepository)));
  assert.equal(scene.query(remove), undefined);
});
