import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineSettings } from "./MachineSettings.ts";
import { machine, unconfirmedHub, unconfirmed } from "./testFleet.ts";

test(
  "an unconfirmed archive change keeps the draft and warns before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSettings, {
        route: AppRoute.Machine({ params: { machineId: machine.id } }),
      });

      const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
      yield* play.focus(folder);
      yield* play.type(folder, "~/Archive");
      yield* play.blur(folder);
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(Locator.text("Not saved.")), undefined);
      assert.equal(play.root.query(folder)?.props?.value, "~/Archive");
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
