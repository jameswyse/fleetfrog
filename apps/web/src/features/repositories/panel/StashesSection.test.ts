import { Effect, Layer, Stream } from "effect";
import { HtmlPlay, HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { TestHost, Locator, Scene } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveRuns, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionEvents } from "../../actions/ActionForm.ts";
import { startBatch } from "../../actions/StartBatch.ts";
import {
  checkout,
  machine,
  mainGit,
  repository,
  featureCheckout,
} from "../../actions/testActionTargets.ts";
import { DropStashesDialog, StashesSection } from "./StashesSection.ts";

const first = { index: 0, message: "Keep these edits", sha: "sha-first" };
const second = { index: 2, message: "Another edit", sha: "sha-second" };

const props = {
  repository,
  machine,
  checkout,
  git: {
    ...mainGit,
    stashes: { items: [first, { index: 1, message: "Unknown", sha: null }, second], total: 4 },
  },
};

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

test("the bulk drop offers only identified stashes, excluding unknown and unreported ones", () => {
  const scene = HtmlScene.start(StashesSection, props).loaded("runs", {
    active: [],
    latest: [],
    activeBatches: [],
  });

  assert.equal(scene.query(button(/^Drop /)), undefined);
  scene.loaded("session", {
    _tag: "Open",
    preferences: defaultPreferences,
    repositoryLayout: unsavedRepositoryLayout,
  });
  assert.equal(scene.query(button(/^Drop stash 1/)), undefined);
  scene.click(button("Drop the 2 listed stashes…"));
  assert.deepEqual(Scene.children(scene.view, DropStashesDialog)[0]?.props, {
    machine,
    path: checkout.path,
    stashes: [first, second],
    blocked: null,
  });
  scene.childEmit(DropStashesDialog, "drop", ActionEvents.Closed());
  assert.equal(scene.pending.length, 0);
});
test("confirming a drop targets the displayed stash identities, including their original indices", () => {
  const scene = HtmlScene.start(DropStashesDialog, {
    machine,
    path: checkout.path,
    stashes: [first, second],
    blocked: null,
  });

  assert(scene.query(Locator.text("Stashes made meanwhile are left alone")));
  scene.click(button("Drop 2 stashes")).expectExact(
    startBatch({
      _tag: "Targeted",
      runs: [
        {
          machineId: machine.id,
          request: {
            _tag: "DropStashes",
            path: checkout.path,
            stashes: [
              { index: 0, sha: "sha-first" },
              { index: 2, sha: "sha-second" },
            ],
          },
        },
      ],
    }),
  );
});

test("when the main checkout disappears, its open confirmation explains why Drop is unavailable", () => {
  const linked = { ...props, checkout: featureCheckout };

  const scene = HtmlScene.start(StashesSection, linked)
    .loaded("session", {
      _tag: "Open",
      preferences: defaultPreferences,
      repositoryLayout: unsavedRepositoryLayout,
    })
    .loaded("runs", { active: [], activeBatches: [], latest: [] });

  scene.click(button("Drop the 2 listed stashes…"));
  scene.props({
    ...linked,
    repository: {
      ...repository,
      checkouts: [{ machineId: machine.id, checkout: featureCheckout }],
    },
  });
  assert.match(Scene.children(scene.view, DropStashesDialog)[0]?.props, {
    blocked: /Trash couldn't show/,
  });
  assert.equal(scene.query(button(/^Drop /)), undefined);
  assert(scene.query(Locator.text("Trash couldn't show")));
});

test(
  "Drop keeps the unconfirmed warning across a disconnect and withholds submission while offline",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(StashesSection, props);
      const submit = button("Drop 2 stashes");
      yield* play.click(button("Drop the 2 listed stashes…"));
      yield* play.click(submit);
      const warning = Locator.text(new HubRequestUnconfirmed({}).message);
      yield* play.expect(warning).toExist();
      play.root.setProps({
        ...props,
        machine: { ...machine, connection: { _tag: "Offline", lastSeenAt: null } },
      });
      yield* play.expect(submit).toBeAbsent();
      yield* play.expect(warning).toExist();
      play.root.setProps(props);
      yield* play.expect(submit).toExist();
      assert(play.root.query(warning));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          CurrentSession.toLayer(() =>
            Stream.make({
              _tag: "Open",
              preferences: defaultPreferences,
              repositoryLayout: unsavedRepositoryLayout,
            }),
          ),
          LiveRuns.toLayer(() => Stream.make({ active: [], activeBatches: [], latest: [] })),
          Layer.mock(Hub, { write: () => Effect.fail(new HubRequestUnconfirmed({})) }),
        ),
      ),
    ),
  ),
);
