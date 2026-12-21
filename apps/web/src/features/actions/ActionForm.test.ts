import { Effect, Exit, Layer, Queue } from "effect";
import { RpcClient, type RpcGroup, type RpcMessage } from "effect/rpc";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { describeCause } from "#/rpc/dashboardClient.ts";
import { Hub } from "#/rpc/Hub.ts";
import { DashboardRpcs, NothingToRun } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "./ActionForm.ts";
import { DiscardDialog } from "./DiscardDialog.ts";
import { PullDialog } from "./PullDialog.ts";
import { StartBatch, startBatch } from "./StartBatch.ts";
import { StashDialog } from "./StashDialog.ts";
import {
  checkout,
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
  target,
} from "./testActionTargets.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");
const git = { ...mainGit, untracked: { items: ["notes", "scratch"], total: 2 } };
const discard = { ...target, checkout: checkoutWith(git), git };

test("discard lists untracked files and offers recovery before confirmation", () => {
  const scene = HtmlScene.start(DiscardDialog, discard);
  assert(scene.query(Locator.text("notes (untracked)")));
  assert(scene.query(Locator.text("Cleanup → Trash")));
  assert.equal(scene.get(button("Cancel")).attrs?.autofocus, "");
  scene.click(button("Cancel")).emitted(ActionEvents.Closed());
});

test("stash shows the original branch and submits the checkout only once", () => {
  const scene = HtmlScene.start(StashDialog, discard);
  assert(scene.query(Locator.text("current")));
  assert(scene.query(Locator.text("git stash pop --index")));
  scene.click(button("Stash 2 files")).expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [{ machineId: machine.id, request: { _tag: "Stash", path: checkout.path } }],
    }),
  );
  assert.equal(scene.get(button("Starting…")).attrs?.disabled, "");
  scene.resolve(StartBatch, batchId).emitted(ActionEvents.Started({ batchId }));
});

test("an entirely skipped pull can only close", () => {
  const scene = HtmlScene.start(PullDialog, { fleet, scope: { _tag: "All" } });
  assert(scene.query(Locator.text("Nothing to pull")));
  assert(scene.query(Locator.text("All 2 checkouts")));
  assert.equal(scene.query(HtmlLocator.role("button", { name: /^Pull / })), undefined);
});

test("a refused pull keeps the original scope available for retry", () => {
  const gitWithRemote = {
    ...mainGit,
    head: {
      _tag: "Branch",
      name: "main",
      upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
    },
  } as const;

  const scope = { _tag: "Repository", repositoryKey: repository.key } as const;

  const scene = HtmlScene.start(PullDialog, {
    scope,
    fleet: {
      ...fleet,
      repositories: [
        {
          ...repository,
          checkouts: [{ machineId: machine.id, checkout: checkoutWith(gitWithRemote) }],
        },
      ],
    },
  });

  const pull = button("Pull 1 checkout");
  scene
    .click(pull)
    .expectExact(startBatch({ _tag: "Pull", scope }))
    .fail(StartBatch, "Nothing to run");
  assert(scene.query(Locator.text("Nothing to run")));
  scene.click(pull).resolve(StartBatch, batchId).emitted(ActionEvents.Started({ batchId }));
});

test("a second confirmation cannot enqueue another discard while the first is pending", () => {
  const story = Story.start(DiscardDialog, discard);

  const request = {
    _tag: "Targeted",
    runs: [{ machineId: machine.id, request: { _tag: "Discard", path: checkout.path } }],
  } as const;

  story
    .send({ _tag: "Submitted", request })
    .keepPending(StartBatch)
    .send({ _tag: "Submitted", request });
  assert.equal(story.pending.length, 1);
});

test(
  "discard reports a batch only after the hub accepts it",
  testEffect(() =>
    Effect.gen(function* () {
      const requests =
        yield* Queue.unbounded<RpcMessage.Request<RpcGroup.Rpcs<typeof DashboardRpcs>>>();

      const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
        onFromClient: ({ message }) =>
          message._tag === "Request"
            ? Queue.offer(requests, message).pipe(Effect.asVoid)
            : Effect.void,
      });

      const play = yield* HtmlPlay.make(DiscardDialog, discard).pipe(
        Effect.provide(
          Layer.mock(Hub, {
            request: (call) =>
              call(client).pipe(Effect.catchCause((cause) => Effect.fail(describeCause(cause)))),
          }),
        ),
      );

      for (const [error, copy] of [
        [new StorageUnavailable({}), "Try again"],
        [new NothingToRun({}), "nothing to run"],
      ] as const) {
        yield* play.click(button("Discard 2 files"));
        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "Targeted",
            runs: [{ machineId: machine.id, request: { _tag: "Discard", path: checkout.path } }],
          },
        });
        yield* write({ _tag: "Exit", clientId: 0, requestId: sent.id, exit: Exit.fail(error) });
        yield* play.expect(Locator.text(copy)).toExist();
        assert.deepEqual(play.root.emitted, []);
      }

      yield* play.click(button("Discard 2 files"));
      const sent = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* TestHost.settle;
      assert.deepEqual(play.root.emitted, [ActionEvents.Started({ batchId })]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("discard counts changed and untracked files even when the preview is capped", () => {
  const mixed = {
    ...mainGit,
    changed: {
      items: [{ path: "tracked", originalPath: null, staged: ".", unstaged: "M" }],
      total: 1,
    },
    untracked: {
      items: ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"],
      total: 9,
    },
  } as const;

  const scene = HtmlScene.start(DiscardDialog, {
    ...target,
    checkout: checkoutWith(mixed),
    git: mixed,
  });

  assert(scene.query(Locator.text("1 changed file and 9 untracked files")));
  assert(scene.query(Locator.text("tracked", { exact: true })));
  assert.equal(scene.query(Locator.text("eight (untracked)")), undefined);
  assert(scene.query(Locator.text("and 2 more")));
  assert(scene.query(button("Discard 10 files")));
});
