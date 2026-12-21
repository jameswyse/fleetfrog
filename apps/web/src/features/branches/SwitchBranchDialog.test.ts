import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { checkout, machine } from "../actions/testActionTargets.ts";
import { SwitchBranchDialog } from "./SwitchBranchDialog.ts";

const props = { machine, checkout, branch: "local", changedFiles: 2, discardUnavailable: null };

const session = {
  _tag: "Open",
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
} as const;

const discard = HtmlLocator.role("radio", { name: /Discard them/ });
const stash = HtmlLocator.role("radio", { name: /Stash them/ });
const button = (name: string) => HtmlLocator.role("button", { name });

test("switch defaults to stash and only sends discard after an explicit choice and a warning", () => {
  const scene = HtmlScene.start(SwitchBranchDialog, props).loaded("session", session);
  assert(HtmlLocator.checked(scene.get(stash)));
  assert.equal(scene.get(button("Stash and switch")).attrs?.type, "button");
  assert.equal(scene.query(Locator.text("Cleanup → Trash")), undefined);

  const request = {
    _tag: "Switch",
    path: checkout.path,
    branch: "local",
    stashChanges: true,
  } as const;

  scene
    .click(button("Stash and switch"))
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [{ machineId: machine.id, request: { ...request, discardChanges: false } }],
      }),
    )
    .fail(StartBatch, new HubRequestFailed({ message: "Try again" }));
  assert(scene.query(Locator.text("Try again")));
  scene.click(discard);
  assert.equal(scene.get(button("Discard and switch")).attrs?.type, "button");
  assert(scene.query(Locator.text("Cleanup → Trash")));
  const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000008");
  scene
    .click(button("Discard and switch"))
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [{ machineId: machine.id, request: { ...request, discardChanges: true } }],
      }),
    )
    .resolve(StartBatch, batchId)
    .emitted(ActionEvents.Started({ batchId }));
});

test("switch hides discard without permission and explains why a worktree cannot use Trash", () => {
  const scene = HtmlScene.start(SwitchBranchDialog, {
    ...props,
    discardUnavailable: "Trash is hidden",
  }).loaded("session", { _tag: "Loading" });

  assert.equal(scene.query(discard), undefined);
  scene.loaded("session", session);
  assert.equal(scene.get(discard).attrs?.disabled, "");
  assert(scene.query(Locator.text("Trash is hidden")));
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});
