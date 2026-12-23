import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineGroupField } from "./MachineGroupField.ts";
import { cloud, homelab, machine, unconfirmedHub } from "./testFleet.ts";

const field = HtmlLocator.role("combobox");

test(
  "a group change that fails goes back to the group the machine is in",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineGroupField, {
        id: "machine-group",
        machine: { ...machine, groupId: homelab.id },
        groups: [cloud, homelab],
      });

      yield* play.change(field, { value: cloud.id });
      assert.equal(play.root.get(field).props?.value, homelab.id);
      assert.deepEqual(
        play.root.emitted.map((event) => event._tag),
        ["Saving", "Failed"],
      );
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
