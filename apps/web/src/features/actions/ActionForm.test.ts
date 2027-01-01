import { Effect, Exit, Layer, Queue, Scope, SubscriptionRef } from "effect";
import { RpcClient, type RpcGroup, type RpcMessage } from "effect/rpc";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed, HubRequestUnconfirmed, makeHubClient } from "#/rpc/Hub.ts";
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

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");
const git = { ...mainGit, untracked: { items: ["notes", "scratch"], total: 2 } };
const discard = { ...target, checkout: checkoutWith(git), git };

test("discard lists untracked files and offers recovery before confirmation", () => {
  const scene = HtmlScene.start(DiscardDialog, discard);
  assert(scene.query(Locator.text("notes (untracked)")));
  assert(scene.query(Locator.text("Discarded changes go to the Trash")));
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
  assert.equal(scene.get(button("Cancel")).attrs?.disabled, "");
  assert.equal(scene.query(button("Close")), undefined);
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
    .expectExact(
      startBatch({
        _tag: "Pull",
        scope,
        targets: [{ machineId: machine.id, repositoryKey: repository.key, path: checkout.path }],
      }),
    )
    .fail(StartBatch, new HubRequestFailed({ message: "Nothing to run" }));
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

const connectedDiscard = Effect.gen(function* () {
  const connection = yield* Scope.fork(yield* Effect.scope);

  const requests =
    yield* Queue.unbounded<RpcMessage.Request<RpcGroup.Rpcs<typeof DashboardRpcs>>>();

  const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) =>
      message._tag === "Request" ? Queue.offer(requests, message).pipe(Effect.asVoid) : Effect.void,
  }).pipe(Scope.provide(connection));

  const hub = yield* makeHubClient(
    yield* SubscriptionRef.make<DashboardClient | null>(client),
    yield* Effect.scope,
  );

  const play = yield* HtmlPlay.make(DiscardDialog, discard).pipe(
    Effect.provide(Layer.mock(Hub, hub)),
  );

  return { connection, requests, play, write };
});

test(
  "losing the connection after sending discard leaves its outcome unconfirmed",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, requests, play } = yield* connectedDiscard;
      yield* play.click(button("Discard 2 files"));
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      yield* Scope.close(connection, Exit.void);
      yield* play
        .expect(Locator.text(new HubRequestUnconfirmed().message, { exact: true }))
        .toExist();
      assert.equal(play.root.model()?.error?._tag, "HubRequestUnconfirmed");
      yield* play.expect(button("Discard 2 files")).toBeDisabled(false);
      yield* play.expect(button("Cancel")).toBeDisabled(false);
      assert.deepEqual(play.root.emitted, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "discard reports a batch only after the hub accepts it",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, play, write } = yield* connectedDiscard;

      for (const [error, tag, copy] of [
        [
          new StorageUnavailable({}),
          "HubRequestUnconfirmed",
          /may have applied.*check.*try again/i,
        ],
        [new NothingToRun({}), "HubRequestFailed", /nothing to run/i],
      ] as const) {
        yield* play.click(button("Discard 2 files"));
        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "StartBatch");
        assert.deepEqual(sent.payload, {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: { _tag: "Discard", path: checkout.path },
                guard: {
                  repositoryKey: repository.key,
                  branch: "current",
                  commit: null,
                  changes: { changed: [], untracked: ["notes", "scratch"] },
                },
              },
            ],
          },
        });
        yield* write({ _tag: "Exit", clientId: 0, requestId: sent.id, exit: Exit.fail(error) });
        yield* TestHost.settle;
        assert.equal(play.root.model()?.error?._tag, tag);
        assert.match(Locator.textOf(play.root.get(HtmlLocator.role("status"))), copy);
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

test("discard stops on an empty list and still checks the repo and HEAD for a capped list", () => {
  const scene = HtmlScene.start(DiscardDialog, discard);
  scene.props({ ...target, checkout, git: mainGit });
  assert(scene.query(Locator.text("There are no changes left to discard.")));
  assert.equal(scene.query(button("Discard 0 files")), undefined);
  const incomplete = { ...mainGit, untracked: { items: ["one"], total: 201 } };
  scene.props({ ...target, checkout: checkoutWith(incomplete), git: incomplete });
  assert(scene.query(Locator.text("The agent reported only some files")));
  scene.click(button("Discard changes")).expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [
        {
          machineId: machine.id,
          request: { _tag: "Discard", path: checkout.path },
          guard: { repositoryKey: repository.key, branch: "current", commit: null },
        },
      ],
    }),
  );
});

test("discard explains that an untracked folder includes later additions", () => {
  const folder = { ...mainGit, untracked: { items: ["scratch/"], total: 1 } };

  const scene = HtmlScene.start(DiscardDialog, {
    ...target,
    checkout: checkoutWith(folder),
    git: folder,
  });

  assert(scene.query(Locator.text("includes new files added inside it since the scan")));
  assert(scene.query(button("Discard changes")));
});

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
