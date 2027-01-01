import { Effect, Exit, Fiber, Layer, Queue, Scope } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { InvalidArchiveFolder } from "@fleetfrog/protocol/dashboard/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { checkout, featureCheckout, machine, repository } from "../actions/testActionTargets.ts";
import { button, batchId, connectedHub, pressEscape } from "../cleanup/testCleanupDialog.ts";
import { ArchiveDialog } from "./ArchiveDialog.ts";
import { FindBorrowingClones } from "./FindBorrowingClones.ts";
import { ReviewSharedArchive } from "./SharedArchive.ts";

const props = {
  machine,
  receivedAt: machine.pairedAt,
  repository,
  checkout,
  fromWorktree: featureCheckout.path,
};

const configured = { ...props, machine: { ...machine, archiveFolder: "~/Archive" } };
const archive = button("Archive");

function archivingWith(capabilities: {
  readonly findsBorrowingClones: true;
  readonly sharedArchive?: true;
}) {
  const { connection } = machine;
  assert(connection._tag === "Online");

  return {
    ...configured,
    machine: {
      ...configured.machine,
      connection: {
        ...connection,
        capabilities: { ...connection.capabilities, ...capabilities },
      },
    },
  };
}

test("archiving names the clones it breaks", () => {
  const scene = HtmlScene.start(
    ArchiveDialog,
    archivingWith({ findsBorrowingClones: true }),
  ).resolve(FindBorrowingClones, { items: ["/shop/stall", "/shop/van"], total: 2 });

  assert(
    scene.query(
      Locator.text(
        "This breaks 2 other clones that borrow its Git history, until you unarchive it: /shop/stall and /shop/van",
      ),
    ),
  );
  scene.click(archive).keepPending(StartBatch);
});

test("archiving doesn't wait for the check for clones", () => {
  HtmlScene.start(ArchiveDialog, archivingWith({ findsBorrowingClones: true }))
    .keepPending(FindBorrowingClones)
    .click(archive)
    .keepPending(StartBatch);
});

test("saving to the shared archive names the clones that moving the original breaks", () => {
  const scene = HtmlScene.start(
    ArchiveDialog,
    archivingWith({ findsBorrowingClones: true, sharedArchive: true }),
  )
    .resolve(FindBorrowingClones, { items: ["/shop/stall"], total: 1 })
    .resolve(ReviewSharedArchive, {
      _tag: "Available",
      share: "aaaaaaaa-0000-4000-8000-000000000001",
      review: {
        beforeBytes: 100,
        keptBytes: 45,
        files: 3,
        excluded: [],
        kept: [],
        fingerprint: "a".repeat(64),
      },
      entries: [],
    });

  assert(
    scene.query(
      Locator.text(
        "This breaks another clone that borrows its Git history, until you restore it: /shop/stall",
      ),
    ),
  );
  assert(!scene.get(button("Save to shared archive")).attrs?.disabled);
});

test("a failed shared review still offers first-time local setup", () => {
  const { connection } = machine;
  assert(connection._tag === "Online");

  const scene = HtmlScene.start(ArchiveDialog, {
    ...props,
    machine: {
      ...machine,
      archiveFolder: null,
      connection: {
        ...connection,
        capabilities: { ...connection.capabilities, sharedArchive: true },
      },
    },
  }).resolve(ReviewSharedArchive, { _tag: "Failed", message: "This copy has linked worktrees." });

  assert(scene.query(Locator.text("This copy has linked worktrees.")));
  scene.click(button("Use a local folder instead"));
  assert(scene.query(Locator.text("Choose an Archive folder, such as ~/Archive.")));
});

test("archive requires a destination and the main checkout", () => {
  for (const target of [props, { ...configured, checkout: featureCheckout }]) {
    const story = Story.start(ArchiveDialog, target).send({ _tag: "Submitted" });
    assert.equal(story.pending.length, 0);
    const scene = HtmlScene.start(ArchiveDialog, target);
    assert.equal(scene.get(archive).attrs?.disabled, "");
    scene.click(button("Cancel")).emitted(ActionEvents.Closed());
  }
});
test("archiving from a worktree previews every move and submits only the main checkout", () => {
  const scene = HtmlScene.start(ArchiveDialog, configured);

  for (const text of [
    "its main checkout",
    "/Users/dev/Archive/shop",
    "/Users/dev/Archive/shop-feature",
    "/Users/dev/Archive/shop-orphan",
    "2 linked worktrees",
  ]) {
    assert(scene.query(Locator.text(text, { exact: text === "/Users/dev/Archive/shop" })));
  }

  scene
    .click(archive)
    .expectExact(
      startBatch({
        _tag: "Targeted",
        runs: [{ machineId: machine.id, request: { _tag: "Archive", path: checkout.path } }],
      }),
    )
    .fail(StartBatch, new HubRequestFailed({ message: "Offline" }));
  assert(scene.query(Locator.text("Offline")));
  scene.click(archive).resolve(StartBatch, batchId).emitted(ActionEvents.Started({ batchId }));
});
test(
  "archive shows a folder refusal, enables a valid destination and closes on Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, next, write } = yield* connectedHub;
      const play = yield* HtmlPlay.make(ArchiveDialog, props).pipe(Effect.provide(layer));
      const field = HtmlLocator.role("textbox", { name: /Archive folder on/ });
      yield* play.focus(field);
      yield* play.type(field, "relative");
      yield* play.blur(field);
      yield* play.expect(Locator.text("Enter a full path")).toExist();
      yield* play.focus(field);
      yield* play.type(field, "~/Archive");
      yield* play.blur(field);
      const sent = yield* next;
      assert.equal(sent.tag, "SetArchiveFolder");
      assert.deepEqual(sent.payload, { machineId: machine.id, folder: "~/Archive" });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new InvalidArchiveFolder({ reason: "Choose another folder." })),
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("That folder can't be")).toExist();
      yield* play.expect(archive).toBeDisabled();
      play.root.setProps(configured);
      yield* TestHost.settle;
      yield* play.expect(archive).toBeDisabled(false);
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [ActionEvents.Closed()]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "leaving Archive after submission neither cancels the batch nor waits for its reply",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write, delivery, interrupts } = yield* testDashboard;
      const route = yield* Scope.fork(yield* Effect.scope);

      const play = yield* HtmlPlay.make(ArchiveDialog, configured).pipe(
        Effect.provide(Layer.mock(Hub, hub)),
        Scope.provide(route),
      );

      yield* delivery.close;
      yield* play.click(archive);
      assert.equal(yield* Queue.size(requests), 0);
      const leaving = yield* Scope.close(route, Exit.void).pipe(Effect.forkChild);
      yield* TestHost.settle;
      const closed = leaving.pollUnsafe();
      yield* delivery.open;
      yield* TestHost.settle;
      const delivered = yield* Queue.clear(requests);
      assert.equal(delivered.length, 1);
      const [sent] = delivered;
      assert(sent);
      assert.equal(sent.tag, "StartBatch");
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* Fiber.join(leaving);
      assert(closed);
      assert.notContains(yield* Queue.clear(interrupts), sent.id);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
