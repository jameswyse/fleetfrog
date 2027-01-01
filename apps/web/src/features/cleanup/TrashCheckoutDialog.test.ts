import { Effect, Exit } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { checkout, machine } from "../actions/testActionTargets.ts";
import { InspectCheckout } from "./InspectCheckout.ts";
import { button, batchId, connectedHub, pressEscape } from "./testCleanupDialog.ts";
import { clean } from "./testInspections.ts";
import { TrashCheckoutDialog } from "./TrashCheckoutDialog.ts";

const props = { machine, checkout, label: "shop" };
const permanent = HtmlLocator.role("checkbox", { name: /Skip the trash/ });
const caches = HtmlLocator.role("checkbox", { name: /Delete caches/ });
const trash = button("Move to the trash");

test("trash waits for a successful checkout inspection and cannot submit twice", () => {
  const story = Story.start(TrashCheckoutDialog, props);
  story
    .keepPending(InspectCheckout)
    .send({ _tag: "Submitted" })
    .resolve(InspectCheckout, { _tag: "Inspected", inspection: clean })
    .send({ _tag: "Submitted" })
    .keepPending(StartBatch)
    .send({ _tag: "Submitted" });
  assert.equal(story.pending.length, 1);
  story.expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [
        {
          machineId: machine.id,
          request: {
            _tag: "Trash",
            path: checkout.path,
            fingerprint: "checkout-fp",
            removeCaches: true,
          },
        },
      ],
    }),
  );
});

test("linked trees require a warning and explicit discard even for a clean checkout", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props);
  assert.equal(scene.query(trash), undefined);
  scene.resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: { ...clean, linkedWorktrees: 2 },
  });
  assert(scene.query(Locator.text("2 linked worktrees go to the trash")));
  assert(HtmlLocator.checked(scene.get(caches)));
  assert(!HtmlLocator.checked(scene.get(permanent)));
  scene.click(caches).click(permanent);
  assert(HtmlLocator.checked(scene.get(caches)));
  assert.equal(scene.get(caches).attrs?.disabled, "");
  assert(scene.query(Locator.text("without being checked")));
  scene.click(permanent);
  assert(!HtmlLocator.checked(scene.get(caches)));
  scene
    .click(permanent)
    .click(button("Delete permanently"))
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [
          {
            machineId: machine.id,
            request: {
              _tag: "Delete",
              path: checkout.path,
              fingerprint: "checkout-fp",
              discardUniqueWork: true,
            },
          },
        ],
      }),
    )
    .fail(StartBatch, new HubRequestUnconfirmed());
  assert(scene.query(Locator.text("may have applied")));
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});

test("a failed fetch lists work at risk before a permanent delete", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props);
  scene.resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: {
      ...clean,
      remote: { _tag: "Unreachable", message: "Offline" },
      unpushedCommits: 2,
      unpushedBranches: [{ name: "topic", commits: 2 }],
      ignored: { items: [{ path: ".env", sizeBytes: 64 }], total: 1 },
      stashes: 1,
    },
  });

  for (const text of ["Offline", "topic (2)", ".env", "1 stash"]) {
    assert(scene.query(Locator.text(text)));
  }

  scene.click(permanent);
  assert(scene.query(Locator.text("lost for good")));
});

test("inspection refusal leaves only cancellation", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props).resolve(InspectCheckout, {
    _tag: "Failed",
    message: "In use",
  });

  assert(scene.query(Locator.text("In use")));
  assert.equal(scene.query(trash), undefined);
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});

test(
  "trash sends the inspected fingerprint and the chosen cache policy to the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, next, write } = yield* connectedHub;
      const play = yield* HtmlPlay.make(TrashCheckoutDialog, props).pipe(Effect.provide(layer));
      const check = yield* next;
      assert.deepEqual(check.payload, {
        machineId: machine.id,
        path: checkout.path,
        worktree: null,
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: check.id,
        exit: Exit.succeed({ _tag: "Inspected", inspection: clean }),
      });
      yield* TestHost.settle;
      yield* play.click(caches);
      yield* play.click(trash);

      const start = yield* next;
      assert.deepEqual(start.payload, {
        request: {
          _tag: "Targeted",
          runs: [
            {
              machineId: machine.id,
              request: {
                _tag: "Trash",
                path: checkout.path,
                fingerprint: "checkout-fp",
                removeCaches: false,
              },
            },
          ],
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: start.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* TestHost.settle;
      assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("permanent deletion of a clean checkout refuses to discard newly discovered work", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props);
  scene.resolve(InspectCheckout, { _tag: "Inspected", inspection: clean }).click(permanent);
  assert(scene.query(Locator.text("cloned again")));
  scene.click(button("Delete permanently")).expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [
        {
          machineId: machine.id,
          request: {
            _tag: "Delete",
            path: checkout.path,
            fingerprint: clean.fingerprint,
            discardUniqueWork: false,
          },
        },
      ],
    }),
  );
});

test(
  "Escape closes Trash while the inspection is pending",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer } = yield* connectedHub;
      const play = yield* HtmlPlay.make(TrashCheckoutDialog, props).pipe(Effect.provide(layer));
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [ActionEvents.Closed()]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("broken worktrees stay in place for both trash and permanent deletion", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props).resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: { ...clean, linkedWorktrees: 1, brokenWorktrees: 2 },
  });

  assert(scene.query(Locator.text("1 linked worktree goes")));
  assert(scene.query(Locator.text("2 broken worktrees")));
  scene.click(permanent);
  assert(scene.query(Locator.text("2 broken worktrees")));
});

test("a nested repository in the only cache prevents permanent deletion and cache removal", () => {
  const nestedRepository = "/shop/node_modules/local";

  const scene = HtmlScene.start(TrashCheckoutDialog, props).resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: {
      ...clean,
      deletionProblem: `Nested repository at ${nestedRepository}`,
      caches: [],
    },
  });

  assert(scene.query(Locator.text(nestedRepository)));
  assert.equal(scene.query(permanent), undefined);
  assert.equal(scene.query(caches), undefined);
});

test("an unrelated cache remains removable when the checkout contains a nested clone", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props).resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: { ...clean, deletionProblem: "Nested repository at /shop/vendor/local" },
  });

  assert(scene.query(caches));
  assert.equal(scene.query(permanent), undefined);
});

test("the dialog names clones that break, and lets the person go ahead", () => {
  const scene = HtmlScene.start(TrashCheckoutDialog, props);

  scene.resolve(InspectCheckout, {
    _tag: "Inspected",
    inspection: { ...clean, borrowingClones: { items: ["/shop/stall", "/shop/van"], total: 2 } },
  });

  assert(
    scene.query(
      Locator.text(
        "This breaks 2 other clones that borrow its Git history, until you restore it: /shop/stall and /shop/van",
      ),
    ),
  );

  scene.click(permanent);

  assert(
    scene.query(
      Locator.text(
        "This breaks 2 other clones that borrow its Git history, and you can't undo it: /shop/stall and /shop/van",
      ),
    ),
  );

  scene.click(button("Delete permanently")).keepPending(StartBatch);
});
