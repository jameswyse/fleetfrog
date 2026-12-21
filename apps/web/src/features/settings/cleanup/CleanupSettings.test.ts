import { DateTime, Effect } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { unconfirmedHub, unconfirmed } from "../../fleet/testFleet.ts";
import { BranchMessage, IgnoredBranches, CleanupSettings } from "./CleanupSettings.ts";

const props = { receivedAt: DateTime.makeUnsafe(0), saved: ["main"] };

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
