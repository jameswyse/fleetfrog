import { Effect, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { CompareVersions } from "./CompareVersions.ts";
import { fleet, live, machine, unconfirmedHub } from "./testFleet.ts";

const pond = (index: number, t3CodeVersion: string) => ({
  ...machine,
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`),
  customName: `Pond ${index}`,
  t3CodeVersion,
});

const machines = Array.from({ length: 100 }, (_, index) =>
  pond(index, index < 90 ? "0.9.1" : "0.9.0"),
);

test(
  "a hundred machines show who is behind, and name the rest when asked",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(CompareVersions, { closesTo: AppRoute.Fleet() });

      yield* play.expect(Locator.text("10 behind")).toExist();
      assert.equal(play.root.query(Locator.text("Pond 80")), undefined);

      yield* play.click(HtmlLocator.role("button", { name: "Show 82 more" }));
      yield* play.expect(Locator.text("Pond 80")).toExist();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines }))))),
  ),
);
