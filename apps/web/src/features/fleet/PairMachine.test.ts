import { Effect, DateTime, Redacted } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PairMachine, PairMessage, CreateOffer } from "./PairMachine.ts";
import { machine, fleet, live, unconfirmedHub, unconfirmed } from "./testFleet.ts";

const props = { route: AppRoute.Pair() };

test("the first fleet report establishes which machines were already paired", () => {
  const story = Story.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("fleet", live({ ...fleet, machines: [{ ...machine, customName: "Office" }] }))
    .expectNone();

  assert.equal(story.model.paired, null);
  assert.deepEqual(story.model.known, [machine.id]);
});

test("a newly paired machine replaces the install command and gets focus", () => {
  const scene = HtmlScene.start(PairMachine, props).loaded(
    "fleet",
    live({ ...fleet, machines: [] }),
  );

  assert(scene.query(Locator.text("FLEETFROG_VERSION=1.1.0")));
  scene.loaded("fleet", live(fleet)).resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("link", { name: "Open studio" })));
  assert(scene.query(Locator.attr("href", "/settings/fleet/" + machine.id)));
  assert.equal(scene.query(Locator.tag("code")), undefined);
});

test(
  "an unconfirmed pairing request offers a retry without showing a pairing command",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PairMachine, props);
      yield* play.submit(Locator.tag("form"));
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* play
        .expect(HtmlLocator.role("button", { name: "Create pairing code" }))
        .toBeDisabled(false);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test("a clock update after sleep hides the expired command and leaves a way to create another code", () => {
  const scene = HtmlScene.start(PairMachine, props).loaded(
    "fleet",
    live({ ...fleet, hubVersion: "source" }),
  );

  const expiresAt = DateTime.makeUnsafe("2026-09-01T00:10:00Z");
  scene.loaded("now", DateTime.toEpochMillis(expiresAt) - 1000);
  scene.submit(Locator.tag("form")).resolve(
    CreateOffer,
    PairMessage.CreatedCode({
      offer: {
        expiresAt,
        command: Redacted.make(crypto.randomUUID()),
        tailnet: false,
        loopback: false,
      },
    }),
  );
  assert(scene.query(Locator.tag("code")));
  assert(scene.query(Locator.text("Waiting for the machine to pair")));
  scene.loaded("now", DateTime.toEpochMillis(expiresAt) + 1000);
  assert(!scene.query(Locator.tag("code")));
  assert(scene.query(HtmlLocator.role("button", { name: "New code" })));
  assert(scene.query(Locator.text("This code has expired")));
});

test("clipboard feedback belongs to the displayed hub build", () => {
  const story = Story.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("now", 0)
    .send(PairMessage.FinishedCopy({ target: "install", key: fleet.hubVersion, success: true }));

  assert.equal(story.model.copy?.success, true);
  story.loaded("fleet", live({ ...fleet, hubVersion: "1.2.0" }));
  assert.equal(story.model.copy, null);
});
