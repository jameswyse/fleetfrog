import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live, unconfirmedHub, unconfirmed } from "../../fleet/testFleet.ts";
import { BranchMessage, IgnoredBranches, CleanupSettings } from "./CleanupSettings.ts";

const props = { branches: ["main"] };

test("branch names are trimmed before checking for duplicates", () => {
  const story = Story.start(IgnoredBranches, props)
    .send(BranchMessage.ChangedDraft({ value: " main " }))
    .send(BranchMessage.SubmittedBranch())
    .resolve(HtmlCommand.Focus, { found: true })
    .expectNone();

  assert.equal(story.model.problem, "main is already in the list.");
});

test("a branch with spaces cannot be ignored", () => {
  const scene = HtmlScene.start(IgnoredBranches, props)
    .type(HtmlLocator.role("textbox", { name: "Branch to ignore" }), "bad name")
    .submit(Locator.tag("form"))
    .resolve(HtmlCommand.Focus, { found: true })
    .expectNone();

  assert(scene.query(Locator.text("can't contain spaces")));
});

test(
  "failed removal restores the ignored branch and focuses the entry field",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(CleanupSettings, { route: AppRoute.CleanupSettings() });
      const remove = HtmlLocator.role("button", { name: "Stop ignoring main" });
      yield* play.click(remove);
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* play.expect(remove).toExist();
      yield* play.expect(HtmlLocator.role("textbox", { name: "Branch to ignore" })).toBeFocused();
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "an ignored branch save keeps another tab's removal when the report precedes the reply",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(CleanupSettings, {
        route: AppRoute.CleanupSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      yield* play.type(HtmlLocator.role("textbox", { name: "Branch to ignore" }), "release");
      yield* play.submit(Locator.tag("form"));
      const request = yield* Queue.take(sent);
      assert.deepEqual(request.payload, { change: { branch: "release", ignored: true } });
      assert(play.root.query(HtmlLocator.role("button", { name: "Stop ignoring release" })));
      yield* SubscriptionRef.set(
        state,
        live({ ...fleet, cleanup: { ignoredBranches: ["release"] } }),
      );
      yield* TestHost.settle;
      yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Saved")));
      assert(play.root.query(HtmlLocator.role("button", { name: "Stop ignoring release" })));
      assert.equal(
        play.root.query(HtmlLocator.role("button", { name: "Stop ignoring main" })),
        undefined,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
