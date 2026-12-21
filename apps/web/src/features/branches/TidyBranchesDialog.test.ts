import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import {
  checkout,
  checkoutWith,
  featureCheckout,
  machine,
  mainGit,
  target,
} from "../actions/testActionTargets.ts";
import { TidyBranchesDialog } from "./TidyBranchesDialog.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const local = HtmlLocator.role("checkbox", { name: /^local/ });
const main = HtmlLocator.role("checkbox", { name: /^main/ });

test("tidy withholds deletion when the linked worktree's main checkout isn't listed", () => {
  const linked = checkoutWith(mainGit, "/work/shop", {
    _tag: "Linked",
    mainPath: "/outside/shop",
  });

  const props = {
    ...target,
    checkout: linked,
    repository: { ...target.repository, checkouts: [{ machineId: machine.id, checkout: linked }] },
    initiallyChosen: ["local"],
    ignoredBranches: [],
  };

  const story = Story.start(TidyBranchesDialog, props);
  story.send({ _tag: "Submitted" });
  assert.equal(story.pending.length, 0);

  const scene = HtmlScene.start(TidyBranchesDialog, props);
  assert.equal(scene.query(HtmlLocator.role("button", { name: /^Delete / })), undefined);
  assert.equal(scene.query(local), undefined);
  assert(scene.query(Locator.text("main checkout at /outside/shop")));
  assert.equal(scene.query(Locator.text("where you can restore them")), undefined);
  scene.click(Locator.text("Close", { exact: true })).emitted(ActionEvents.Closed());
});

test("tidy keeps default and local branches unchecked, shows ignored and protected branches, and submits only selected SHAs", () => {
  const scene = HtmlScene.start(TidyBranchesDialog, { ...target, ignoredBranches: ["behind"] });
  assert.equal(HtmlLocator.checked(scene.get(local)), false);
  assert.equal(HtmlLocator.checked(scene.get(main)), false);
  assert(scene.query(Locator.text("The default branch")));
  assert(scene.query(Locator.text("2 commits only here")));
  assert(scene.query(Locator.text("Leaving out behind")));
  assert(scene.query(Locator.text("Checked out here")));
  assert.equal(scene.get(button("Delete 0 branches")).attrs?.disabled, "");
  scene.click(button("Select all in Only on this machine"));
  assert(HtmlLocator.checked(scene.get(local)));
  scene.click(button("Select none in Only on this machine")).click(main);
  const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000001");
  scene
    .click(button("Delete 1 branch"))
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [
          {
            machineId: machine.id,
            request: {
              _tag: "DeleteBranches",
              path: checkout.path,
              branches: [{ name: "main", sha: "main-sha" }],
            },
          },
        ],
      }),
    )
    .resolve(StartBatch, batchId)
    .emitted(ActionEvents.Started({ batchId }));
});

test("tidy keeps a linked worktree's selection after a refusal when its main checkout is listed", () => {
  assert(featureCheckout.status._tag === "Read");
  const { git } = featureCheckout.status;

  const scene = HtmlScene.start(TidyBranchesDialog, {
    ...target,
    checkout: featureCheckout,
    git: { ...git, branches: { ...git.branches, total: 8 } },
    ignoredBranches: [],
    initiallyChosen: ["local"],
  });

  assert(scene.query(Locator.text("2 branches weren't listed")));
  scene
    .click(button("Delete 1 branch"))
    .fail(StartBatch, new HubRequestFailed({ message: "Try again" }));
  assert(HtmlLocator.checked(scene.get(local)));
  assert(scene.query(Locator.text("Try again")));
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});

test("tidy selects a merged pull request only while its recorded tip matches", () => {
  assert(checkout.github !== null);

  const merged = {
    number: 42,
    url: "https://github.com/acme/shop/pull/42",
    branch: "behind",
    sha: "behind-sha",
  };

  const scene = HtmlScene.start(TidyBranchesDialog, {
    ...target,
    checkout: {
      ...checkout,
      github: {
        ...checkout.github,
        mergedPullRequests: [merged, { ...merged, branch: "local", sha: "old-local-sha" }],
      },
    },
    ignoredBranches: [],
  });

  assert(scene.query(Locator.text("Merged in #42")));
  assert.equal(scene.get(button("Delete 1 branch")).attrs?.type, "button");
  assert(HtmlLocator.checked(scene.get(HtmlLocator.role("checkbox", { name: /^behind/ }))));
  assert.equal(HtmlLocator.checked(scene.get(local)), false);
  scene.click(button("Delete 1 branch")).expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [
        {
          machineId: machine.id,
          request: {
            _tag: "DeleteBranches",
            path: checkout.path,
            branches: [{ name: "behind", sha: "behind-sha" }],
          },
        },
      ],
    }),
  );
});

test("tidy warns about local commits on the default branch without promising remote recovery", () => {
  const git = { ...mainGit, defaultBranch: "local" };

  const scene = HtmlScene.start(TidyBranchesDialog, {
    ...target,
    git,
    checkout: checkoutWith(git),
    ignoredBranches: [],
  });

  assert(scene.query(Locator.text("The default branch. 2 commits only here")));
  assert.equal(scene.query(Locator.text("check it out again from the remote")), undefined);
  assert.equal(HtmlLocator.checked(scene.get(local)), false);
});
