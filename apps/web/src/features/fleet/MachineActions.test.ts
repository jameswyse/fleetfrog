import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActionMessage, MachineActions, RemovalEvent, RemoveMachine } from "./MachineActions.ts";
import { machine, fleet, unconfirmedHub, unconfirmed } from "./testFleet.ts";

test("removing a machine requires a fresh confirmation after cancel", () => {
  const story = Story.start(MachineActions, { machine, fleet })
    .send(ActionMessage.RequestedRemoval())
    .send(ActionMessage.CancelledRemoval())
    .emitted(RemovalEvent.CancelledRemoval())
    .send(ActionMessage.ConfirmedRemoval())
    .expectNone();

  story
    .send(ActionMessage.RequestedRemoval())
    .send(ActionMessage.ConfirmedRemoval())
    .emitted(RemovalEvent.ConfirmedRemoval({ machine }))
    .expectExact(RemoveMachine.make({ machineId: machine.id }))
    .resolve(RemoveMachine, ActionMessage.FailedRemoval({ message: unconfirmed }));
  assert.equal(story.model.open, true);
});

test(
  "storage failure leaves the removal dialog open for retry",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineActions, { machine, fleet });
      yield* play.click(HtmlLocator.role("button", { name: "Remove machine…" }));
      yield* play.submit(Locator.tag("form"));
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* play
        .expect(HtmlLocator.role("button", { name: "Remove machine" }))
        .toBeDisabled(false);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
