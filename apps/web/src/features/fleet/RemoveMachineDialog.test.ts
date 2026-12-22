import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { RemoveMachineDialog } from "./RemoveMachineDialog.ts";
import { machine, unconfirmed, unconfirmedHub } from "./testFleet.ts";

test(
  "a removal that fails leaves the dialog open to try again",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RemoveMachineDialog, { machine });

      yield* play.submit(Locator.tag("form"));
      yield* play.expect(Locator.text(unconfirmed)).toExist();
      yield* play
        .expect(HtmlLocator.role("button", { name: "Remove machine" }))
        .toBeDisabled(false);
      assert.deepEqual(play.root.emitted, []);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
