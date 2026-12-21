import { Effect, Exit, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineIconPicker } from "./MachineIconPicker.ts";
import { controlledHub, machine, unconfirmed, unconfirmedHub } from "./testFleet.ts";

const radio = (name: string) => HtmlLocator.role("radio", { name });

test(
  "choosing an icon saves it, and matching the machine again clears it",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineIconPicker, { machine });

        yield* play.click(radio("NAS, four bays"));
        const choice = yield* Queue.take(sent);
        assert.deepEqual(choice.payload, {
          machineId: machine.id,
          icon: { _tag: "Device", name: "nas-4" },
        });
        yield* write({ _tag: "Exit", clientId: 0, requestId: choice.id, exit: Exit.void });
        yield* TestHost.settle;

        yield* play.click(HtmlLocator.role("button", { name: "Match to this machine" }));
        const reset = yield* Queue.take(sent);
        assert.deepEqual(reset.payload, { machineId: machine.id, icon: null });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an icon the hub didn't confirm goes back to the machine's current one",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineIconPicker, { machine });

      yield* play.click(radio("NAS, four bays"));
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(radio("NAS, four bays"))?.props?.checked, false);
      assert.equal(play.root.query(radio("Mac mini"))?.props?.checked, true);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
