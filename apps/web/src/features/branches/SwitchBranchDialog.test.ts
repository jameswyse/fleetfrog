import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import {
  checkout,
  checkoutWith,
  machine,
  mainGit,
  repository,
} from "../actions/testActionTargets.ts";
import { SwitchBranchDialog } from "./SwitchBranchDialog.ts";

const edits = [{ path: "notes", originalPath: null, staged: ".", unstaged: "M" }] as const;

const props = {
  machine,
  checkout: checkoutWith({ ...mainGit, changed: { items: edits, total: 1 } }),
  branch: "local",
  changedFiles: 1,
};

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
  assert.equal(scene.query(Locator.text("Discarded changes go to the Trash")), undefined);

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
  assert(scene.query(Locator.text("Discarded changes go to the Trash")));
  const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000008");
  scene
    .click(button("Discard and switch"))
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [
          {
            machineId: machine.id,
            request: { ...request, stashChanges: false, discardChanges: true },
            guard: {
              repositoryKey: repository.key,
              branch: "current",
              commit: null,
              changes: { changed: edits, untracked: [] },
            },
          },
        ],
      }),
    )
    .resolve(StartBatch, batchId)
    .emitted(ActionEvents.Started({ batchId }));
});

test("switch names replacements, leaves siblings out and explains the check for an incomplete list", () => {
  const git = {
    ...mainGit,
    changed: {
      items: [{ path: "new", originalPath: "src/file", staged: "R", unstaged: "." }],
      total: 1,
    },
    untracked: { items: ["src/file", "src/other"], total: 2 },
  } as const;

  const scene = HtmlScene.start(SwitchBranchDialog, {
    ...props,
    checkout: checkoutWith(git),
  }).loaded("session", session);

  assert(scene.query(Locator.text("src/file")));
  assert.equal(scene.query(Locator.text("src/other")), undefined);
  scene.click(discard);
  assert(scene.query(Locator.text("src/file")));

  const partial = HtmlScene.start(SwitchBranchDialog, {
    ...props,
    checkout: checkoutWith({ ...git, untracked: { ...git.untracked, total: 201 } }),
  }).loaded("session", session);

  assert(partial.query(Locator.text("The agent reported only some files")));
  partial.click(discard);
  assert.equal(partial.get(button("Discard and switch")).attrs?.disabled, undefined);
});

test("a refresh that clears tracked changes stops discard and switch", () => {
  const scene = HtmlScene.start(SwitchBranchDialog, props)
    .loaded("session", session)
    .click(discard);

  scene.props({ ...props, checkout, changedFiles: 0 });
  assert.equal(scene.query(button("Discard and switch")), undefined);
  assert(scene.query(Locator.text("There are no tracked changes left")));
});

test("switch hides discard without permission", () => {
  const scene = HtmlScene.start(SwitchBranchDialog, {
    ...props,
  }).loaded("session", { _tag: "Loading" });

  assert.equal(scene.query(discard), undefined);
  scene.loaded("session", session);
  assert.equal(scene.get(discard).attrs?.disabled, undefined);
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});
