import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LiveFleet } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LiveAlertsTurnedOff, SwitchAlert } from "../../alerts/alertsTurnedOff.ts";
import { fleet, live, machine } from "../../fleet/testFleet.ts";
import { AlertSettingsView, FocusSwitch } from "./AlertSettings.ts";

import type { AlertSwitch, AlertTurnedOff } from "@fleetfrog/protocol/domain/alert";

const openSettings = Effect.fnUntraced(function* (
  signedIn: boolean,
  off: ReadonlyArray<AlertTurnedOff> = [],
) {
  const turnedOff = yield* SubscriptionRef.make(off);
  const switches: Array<AlertSwitch> = [];
  const focused: Array<string> = [];

  const context = yield* Layer.build(
    Layer.mergeAll(
      LiveFleet.toLayer(() => Stream.make(live(fleet)).pipe(Stream.concat(Stream.never))),
      LiveAlertsTurnedOff.toLayer(() =>
        SubscriptionRef.changes(turnedOff).pipe(
          Stream.map((value) => ({ _tag: "Ready", value }) as const),
        ),
      ),
      SwitchAlert.toLayer((change) => Effect.sync(() => void switches.push(change))),
      FocusSwitch.toLayer(({ id }) => Effect.sync(() => void focused.push(id))),
    ),
  );

  const play = yield* HtmlPlay.make(AlertSettingsView, { signedIn }).pipe(Effect.provide(context));
  yield* TestHost.settle;

  return { play, turnedOff, switches, focused };
});

const toggle = (name: string) => HtmlLocator.role("switch", { name });

test(
  "each alert can be turned off everywhere, and the disk alert shows both of its limits",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, switches } = yield* openSettings(true);
      yield* play
        .expect(Locator.text("90% full with under 100 GB free, or 97% full at any size"))
        .toExist();

      yield* play.click(toggle("Backup failed"));
      yield* TestHost.settle;
      assert.deepEqual(switches, [{ condition: "backup-failed", on: false }]);
      yield* play.expect(Locator.text("Saved")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a disk whose alert is off is named under it, and turning it on moves focus to the switch",
  testEffect(() =>
    Effect.gen(function* () {
      const condition = "disk-nearly-full";
      const subject = `${machine.id}/archive`;
      const exception = { condition, subject, title: "Disk nearly full", machineId: machine.id };
      const { play, turnedOff, switches, focused } = yield* openSettings(true, [exception]);

      yield* play
        .expect(HtmlLocator.role("button", { name: /^Turn on Disk nearly full for archive on /u }))
        .toExist();
      yield* play.click(HtmlLocator.role("button", { name: /^Turn on Disk nearly full for/u }));
      yield* TestHost.settle;
      assert.deepEqual(switches, [{ condition, subject, on: true }]);
      assert.deepEqual(focused, [condition]);

      yield* SubscriptionRef.set(turnedOff, [
        exception,
        { condition, title: null, machineId: null },
      ]);
      yield* TestHost.settle;
      assert.equal(play.root.get(toggle("Disk nearly full")).attrs?.["aria-checked"], "false");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a hub without sign-in lists only the alerts it shows",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSettings(false);
      const listed = (name: string) => play.root.query(toggle(name)) !== undefined;

      assert.deepEqual(["Server offline", "Backup failed", "Tailscale key expired"].map(listed), [
        true,
        false,
        false,
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
