import { DateTime, Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { Hub, HubRequestFailed, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { NothingToRun } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  machine,
  repository,
  checkout,
  mainGit,
  checkoutWith,
  current,
  target as props,
} from "../actions/testActionTargets.ts";
import { SwitchBranchMenu, SwitchBranchMenuEvents } from "./SwitchBranchMenu.ts";

import type { ActionRun, RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";

const noRuns: RunsSnapshot = { active: [], activeBatches: [], latest: [] };

const activeRun: ActionRun = {
  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  machineId: machine.id,
  machineName: "studio",
  repositoryKey: repository.key,
  repositoryName: repository.name,
  path: checkout.path,
  request: { _tag: "Fetch", path: checkout.path },
  state: {
    _tag: "Running",
    startedAt: DateTime.makeUnsafe("2026-09-26T00:00:00Z"),
    progress: null,
  },
};

const refusal = new HubRequestFailed({ message: "Try again" });

function layer(
  runs: RunsSnapshot,
  hub = Layer.mock(Hub, { startBatch: () => Effect.fail(refusal) }),
) {
  return Layer.mergeAll(
    LiveRuns.toLayer(() => Stream.make(runs).pipe(Stream.concat(Stream.never))),
    hub,
    CurrentSession.toLayer(() => Stream.never),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

const trigger = HtmlLocator.role("button", { name: "Switch branch" });
const dialog = HtmlLocator.role("dialog", { name: "Switch branch" });
const localBranch = HtmlLocator.role("button", { name: /^Switch to local 2 unpushed$/ });
const behindBranch = HtmlLocator.role("button", { name: /^Switch to behind / });

test(
  "opening the menu keeps focus on the trigger so a second activation closes it without switching",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SwitchBranchMenu, props);
      yield* play.click(trigger);
      const { host } = yield* TestHost.TestHost;
      assert(
        host.mounts().some(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false })),
      );
      yield* play.click(trigger);
      yield* play.expect(dialog).toBeAbsent();
      assert.equal(play.root.query(Locator.text("Try again")), undefined);
      assert.deepEqual(play.root.emitted, []);
    }).pipe(Effect.provide(layer(noRuns))),
  ),
);

test(
  "lists other branches recently first and shows a failure when the hub refuses a clean switch",
  testEffect(() =>
    Effect.gen(function* () {
      const started: string[] = [];

      const play = yield* playWithToasts((h) =>
        SwitchBranchMenu(h, {
          props,
          onEmit: {
            Started: ({ batchId }) => void started.push(batchId),
            SelectedWorktree: () => undefined,
          },
        }),
      );

      yield* play.click(trigger);
      yield* play.expect(dialog).toExist();

      const items = play.root.all(HtmlLocator.role("button", { name: /^Switch to / }));
      assert.deepEqual(
        items.map((item) => HtmlLocator.nameOf(play.root.container, item)),
        [
          "Switch to local 2 unpushed",
          "Switch to behind 2 commits to push 1 commit to pull",
          "Switch to main Merged",
        ],
      );
      assert.equal(
        play.root.query(HtmlLocator.role("button", { name: /^Switch to current/ })),
        undefined,
      );

      yield* play.click(behindBranch);

      yield* play.expect(Locator.text("Try again")).toExist();
      assert.deepEqual(started, []);
      yield* play.expect(dialog).toBeAbsent();
    }).pipe(Effect.provide(layer(noRuns))),
  ),
);

test(
  "offers worktrees that FleetFrog lists and disables ones it doesn't",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SwitchBranchMenu, props);
      yield* play.click(trigger);

      assert(play.root.query(Locator.text("Checked out in another worktree", { exact: true })));

      const listed = HtmlLocator.role("button", {
        name: "Show the worktree at /home/dev/Projects/shop-feature, which has feature checked out",
      });

      const unlisted = HtmlLocator.role("button", {
        name: "orphan is checked out at /home/dev/Projects/shop-orphan, which FleetFrog doesn't list",
      });

      yield* play.expect(listed).toBeDisabled(false);
      yield* play.expect(unlisted).toBeDisabled();
      assert(play.root.query(Locator.text("FleetFrog doesn't list this worktree.")));
      assert(play.root.query(Locator.text("shop-feature", { exact: true })));
      assert(play.root.query(Locator.text("shop-orphan", { exact: true })));

      yield* play.click(listed);

      assert.deepEqual(play.root.emitted, [
        SwitchBranchMenuEvents.SelectedWorktree({ path: "/home/dev/Projects/shop-feature" }),
      ]);
      yield* play.expect(dialog).toBeAbsent();
    }).pipe(Effect.provide(layer(noRuns))),
  ),
);

test(
  "disables branch switching and says why when the checkout is busier or blocked",
  testEffect(() =>
    Effect.gen(function* () {
      const busy = yield* HtmlPlay.make(SwitchBranchMenu, props);
      yield* busy.click(trigger);
      yield* busy.expect(localBranch).toBeDisabled();
      assert.equal(busy.root.query(Locator.text("Switching isn't available:")), undefined);

      const mergeGit: GitStatus = { ...mainGit, operation: "merge" };

      const mergeProps = {
        ...props,
        git: mergeGit,
        checkout: checkoutWith(mergeGit),
      };

      const blocked = yield* HtmlPlay.make(SwitchBranchMenu, mergeProps);
      yield* blocked.click(trigger);
      yield* blocked.expect(localBranch).toBeDisabled();
      assert(
        blocked.root.query(
          Locator.text(
            "Switching isn't available: A merge is in progress. Finish or abort it first.",
            { exact: true },
          ),
        ),
      );
      yield* blocked
        .expect(
          HtmlLocator.role("button", {
            name: "Show the worktree at /home/dev/Projects/shop-feature, which has feature checked out",
          }),
        )
        .toBeDisabled(false);
    }).pipe(Effect.provide(layer({ active: [activeRun], activeBatches: [], latest: [] }))),
  ),
);

test(
  "renders nothing when there is no other branch to switch to",
  testEffect(() =>
    Effect.gen(function* () {
      const onlyCurrentGit: GitStatus = {
        ...mainGit,
        branches: { items: [current], total: 1 },
      };

      const play = yield* HtmlPlay.make(SwitchBranchMenu, {
        ...props,
        git: onlyCurrentGit,
        checkout: checkoutWith(onlyCurrentGit),
      });

      assert.equal(play.root.query(trigger), undefined);
    }).pipe(Effect.provide(layer(noRuns))),
  ),
);

test(
  "a changed checkout asks what to do with the changes before switching",
  testEffect(() =>
    Effect.gen(function* () {
      const git: GitStatus = { ...mainGit, changed: { items: [], total: 1 } };

      const play = yield* HtmlPlay.make(SwitchBranchMenu, {
        ...props,
        git,
        checkout: checkoutWith(git),
      });

      yield* play.click(trigger);
      yield* play.click(localBranch);
      assert.deepEqual(play.root.emitted, []);
      yield* play.expect(HtmlLocator.role("button", { name: "Stash and switch" })).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(trigger).toBeFocused();
      yield* play.expect(HtmlLocator.role("button", { name: "Stash and switch" })).toBeAbsent();
    }).pipe(Effect.provide(layer(noRuns))),
  ),
);

test(
  "closing a pending switch leaves the confirmed write running until the hub responds",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write, interrupts } = yield* testDashboard;
      const git: GitStatus = { ...mainGit, changed: { items: [], total: 1 } };

      const play = yield* HtmlPlay.make(SwitchBranchMenu, {
        ...props,
        git,
        checkout: checkoutWith(git),
      }).pipe(Effect.provide(layer(noRuns, Layer.mock(Hub, hub))));

      yield* play.click(trigger);
      yield* play.click(localBranch);
      yield* play.click(HtmlLocator.role("button", { name: "Stash and switch" }));
      yield* play.expect(HtmlLocator.role("button", { name: "Starting…" })).toBeDisabled();
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      assert.notContains(yield* Queue.clear(interrupts), sent.id);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new NothingToRun({})),
      });
      yield* play.expect(trigger).toBeFocused();
      assert.deepEqual(play.root.emitted, []);
    }),
  ),
);
