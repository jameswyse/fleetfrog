import { Effect, Exit, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineIconControl } from "./MachineIconControl.ts";
import { controlledHub, machine, unconfirmed, unconfirmedHub } from "./testFleet.ts";

import type { MachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

const radio = (name: string) => HtmlLocator.role("radio", { name });
const button = (name: string) => HtmlLocator.role("button", { name });

const openPicker = Effect.gen(function* () {
  yield* Effect.promise(() => import("./MachineIconPicker.ts"));

  const play = yield* HtmlPlay.make(MachineIconControl, { machine, trigger: "button" });
  const checked = (name: string) => play.root.query(radio(name))?.props?.checked;

  const receive = (customIcon: MachineIcon) => {
    play.root.setProps({ machine: { ...machine, customIcon }, trigger: "button" });

    return TestHost.settle;
  };

  yield* play.click(button("Change icon"));
  yield* TestHost.settle;

  return { play, checked, receive };
});

test(
  "choosing an icon saves it, and matching the machine again clears it",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const { play } = yield* openPicker;

        yield* play.click(radio("NAS, four bays"));
        const choice = yield* Queue.take(sent);
        assert.deepEqual(choice.payload, {
          machineId: machine.id,
          icon: { _tag: "Device", name: "nas-4" },
        });
        yield* write({ _tag: "Exit", clientId: 0, requestId: choice.id, exit: Exit.void });
        yield* TestHost.settle;

        yield* play.click(button("Match to this machine"));
        const reset = yield* Queue.take(sent);
        assert.deepEqual(reset.payload, { machineId: machine.id, icon: null });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a choice still waiting to save is saved after the picker closes and shows when it reopens",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const { play } = yield* openPicker;

        yield* play.click(radio("NAS, four bays"));
        yield* play.click(radio("Laptop"));
        const first = yield* Queue.take(sent);
        yield* play.click(button("Done"));
        yield* play.click(button("Change icon"));
        yield* play.expect(Locator.text("Saving…")).toExist();
        yield* write({ _tag: "Exit", clientId: 0, requestId: first.id, exit: Exit.void });
        yield* TestHost.settle;

        assert.equal(yield* Queue.size(sent), 1);
        const second = yield* Queue.take(sent);
        assert.deepEqual(second.payload, {
          machineId: machine.id,
          icon: { _tag: "Device", name: "laptop" },
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open picker keeps a choice while it saves, then follows changes made elsewhere",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const { play, checked, receive } = yield* openPicker;

        yield* play.click(radio("NAS, four bays"));
        const choice = yield* Queue.take(sent);
        yield* receive({ _tag: "Device", name: "rack" });
        assert.equal(checked("NAS, four bays"), true);

        yield* write({ _tag: "Exit", clientId: 0, requestId: choice.id, exit: Exit.void });
        yield* TestHost.settle;
        yield* receive({ _tag: "Device", name: "nas-4" });
        yield* receive({ _tag: "Device", name: "laptop" });
        assert.equal(checked("NAS, four bays"), false);
        assert.equal(checked("Laptop"), true);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an icon the hub didn't confirm goes back to the machine's current one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, checked } = yield* openPicker;

      yield* play.click(radio("NAS, four bays"));
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(checked("NAS, four bays"), false);
      assert.equal(checked("Mac mini"), true);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
