import { Effect, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { CompareVersions } from "./CompareVersions.ts";
import { fleet, live, machine, unconfirmedHub } from "./testFleet.ts";

const machines = Array.from({ length: 100 }, (_, index) => ({
  ...machine,
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`),
  customName: `Pond ${index}`,
  t3CodeVersion: index < 90 ? "0.9.1" : index < 99 ? "0.9.0" : null,
}));

const comparing = Stream.make(live({ ...fleet, machines }));

test(
  "a hundred machines start folded into their versions, and opening one lists only its machines",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(CompareVersions, {
        route: AppRoute.Versions(),
        owner: null,
      });

      const listed = () => play.root.all(HtmlLocator.role("link", { name: /^Pond/ })).length;

      yield* play.expect(HtmlLocator.role("button", { name: /^0\.9\.1.*90 machines/ })).toExist();
      yield* play
        .expect(HtmlLocator.role("button", { name: /^No version seen.*1 machine/ }))
        .toExist();
      assert.equal(listed(), 0);

      yield* play.click(HtmlLocator.role("button", { name: /^0\.9\.0.*9 machines/ }));
      assert.equal(listed(), 9);
    }).pipe(Effect.provide(unconfirmedHub(comparing))),
  ),
);
