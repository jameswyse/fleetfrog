import { Effect, Layer, Stream, DateTime } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Popover } from "effect/ui/kit";
import { Scene, TestHost, Locator, Story } from "effect/ui/testing";
import { test, assert } from "ubqtest";

import { LiveRuns, Hub, HubRequestUnconfirmed, HubRequestFailed } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { BatchId, RunId, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { DiscardDialog } from "../../actions/DiscardDialog.ts";
import { StartBatch, startBatch } from "../../actions/StartBatch.ts";
import {
  featureCheckout,
  checkoutWith,
  mainGit,
  checkout,
  machine,
  repository,
} from "../../actions/testActionTargets.ts";
import { ArchiveDialog } from "../../archive/ArchiveDialog.ts";
import { RemoveWorktreeDialog } from "../../cleanup/RemoveWorktreeDialog.ts";
import { TrashCheckoutDialog } from "../../cleanup/TrashCheckoutDialog.ts";
import { CheckoutActions } from "./CheckoutActions.ts";
import { keepActionFocus } from "./keepActionFocus.ts";

const props = { repository, machine, checkout, receivedAt: machine.pairedAt };
const scope = { _tag: "Checkout", machineId: machine.id, path: checkout.path } as const;
const button = (name: string) => HtmlLocator.role("button", { name });
const runs = { active: [], latest: [], activeBatches: [] };

const active: ActionRun = {
  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  machineId: machine.id,
  machineName: "studio",
  repositoryKey: repository.key,
  repositoryName: repository.name,
  path: checkout.path,
  request: { _tag: "Fetch", path: checkout.path },
  state: { _tag: "Running", startedAt: machine.pairedAt, progress: "Receiving objects: 10%" },
};

test("a second request while fetching cannot enqueue a pull against the checkout", () => {
  const story = Story.start(CheckoutActions, props);
  story
    .loaded("session", { _tag: "Loading" })
    .loaded("runs", runs)
    .send({ _tag: "RequestedAction", action: "Fetch" })
    .expectExact(startBatch({ _tag: "Fetch", scope }))
    .keepPending(StartBatch)
    .send({ _tag: "RequestedAction", action: "Pull" });
  assert.equal(story.pending.length, 1);
  story
    .fail(StartBatch, new HubRequestFailed({ message: "Offline" }))
    .send({ _tag: "RequestedAction", action: "Fetch" })
    .expectExact(startBatch({ _tag: "Fetch", scope }));
});

test("an active run blocks fetch, shows its progress and offers cancellation of that run", () => {
  const scene = HtmlScene.start(CheckoutActions, props)
    .loaded("session", { _tag: "Loading" })
    .loaded("runs", { ...runs, active: [active] });

  assert.equal(scene.get(button("Fetch")).attrs?.disabled, "");
  assert(scene.query(Locator.text("Receiving objects")));
  scene.expectMount(keepActionFocus()).click(button("Cancel"));
  assert.match(scene.pending[0]?.command.args, { runId: active.id });
  assert.equal(scene.get(button("Cancelling…")).attrs?.["aria-disabled"], "true");
});

test("an offline checkout explains why actions are disabled", () => {
  const scene = HtmlScene.start(CheckoutActions, {
    ...props,
    machine: { ...machine, connection: { _tag: "Offline", lastSeenAt: null } },
  });

  assert.equal(scene.get(button("Fetch")).attrs?.disabled, "");
  assert.equal(scene.get(button("Pull")).attrs?.disabled, "");
  assert(scene.query(Locator.text("offline")));
});

function menu(target: typeof props) {
  return HtmlScene.start(CheckoutActions, target)
    .loaded("session", {
      _tag: "Open",
      preferences: defaultPreferences,
      repositoryLayout: unsavedRepositoryLayout,
    })
    .loaded("runs", runs)
    .childEmit(Popover, "more", {
      _tag: "RequestedOpen",
      triggerId: null,
      reason: "trigger-press",
    });
}

test("discard explains when the agent reported only part of the list", () => {
  const partial = checkoutWith({ ...mainGit, untracked: { items: ["notes"], total: 201 } });
  const scene = menu({ ...props, checkout: partial });
  assert.equal(scene.get(button("Discard changes…")).attrs?.disabled, "");
  assert(scene.query(Locator.text("Review and discard them on the machine")));
});

test("an open discard shows the latest files for the selected checkout", () => {
  const dirty = (items: string[]) =>
    checkoutWith({ ...mainGit, untracked: { items, total: items.length } });

  const scene = menu({ ...props, checkout: dirty(["one"]) }).click(button("Discard changes…"));
  scene.props({ ...props, checkout: dirty(["one", "two"]) });
  assert.match(Scene.children(scene.view, DiscardDialog)[0]?.props, {
    git: { untracked: { total: 2 } },
  });
});

test("archiving a linked worktree previews the latest main checkout and archive folder together", () => {
  const linked = { ...props, checkout: featureCheckout };
  const scene = menu(linked).click(button("Archive…"));
  const main = checkoutWith({ ...mainGit, worktrees: [] });

  const latest = {
    ...repository,
    checkouts: [main, featureCheckout].map((item) => ({ machineId: machine.id, checkout: item })),
  };

  const updated = { ...machine, archiveFolder: "/archive" };
  const receivedAt = DateTime.add(machine.pairedAt, { seconds: 1 });
  scene.props({ ...linked, repository: latest, machine: updated, receivedAt });
  assert.deepEqual(Scene.children(scene.view, ArchiveDialog)[0]?.props, {
    repository: latest,
    machine: updated,
    receivedAt,
    checkout: main,
    fromWorktree: featureCheckout.path,
  });
});

test("a main checkout goes to Trash while a linked one gets Remove with its own inspection", () => {
  const main = menu(props).click(button("Move to the trash…"));
  assert.deepEqual(Scene.children(main.view, TrashCheckoutDialog)[0]?.props, {
    machine,
    checkout,
    label: repository.label,
  });
  const linked = { ...props, checkout: featureCheckout };
  const scene = menu(linked).click(button("Remove worktree…"));
  const review = () => Scene.children(scene.view, RemoveWorktreeDialog)[0]?.props;
  assert.deepEqual(review(), {
    machine,
    mainPath: checkout.path,
    worktree: featureCheckout.path,
  });
  scene.props({
    ...linked,
    repository: {
      ...repository,
      checkouts: [{ machineId: machine.id, checkout: featureCheckout }],
    },
  });
  assert.match(review(), { worktree: featureCheckout.path });
});

test(
  "an unconfirmed cancellation displays the hub warning and leaves the active run available",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* playWithToasts((h) => CheckoutActions(h, { props }));
      yield* play.click(button("Cancel"));
      yield* play.expect(Locator.text(new HubRequestUnconfirmed({}).message)).toExist();
      assert.equal(play.root.get(button("Cancel")).attrs?.disabled, undefined);
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Layer.mock(Hub, { write: () => Effect.fail(new HubRequestUnconfirmed({})) }),
        CurrentSession.toLayer(() => Stream.never),
        LiveRuns.toLayer(() => Stream.make({ ...runs, active: [active] })),
      ]),
    ),
  ),
);

test("a linked worktree cannot cancel a replacement repo’s fetch at its old main path", () => {
  const replacement = {
    ...active,
    repositoryKey: RepositoryKey.make("remote:github.com/acme/other"),
  };

  const scene = HtmlScene.start(CheckoutActions, { ...props, checkout: featureCheckout })
    .loaded("session", { _tag: "Loading" })
    .loaded("runs", { ...runs, active: [replacement] });

  assert.equal(scene.query(button("Cancel")), undefined);
  scene.loaded("runs", { ...runs, active: [active] });
  assert(scene.query(button("Cancel")));
});
