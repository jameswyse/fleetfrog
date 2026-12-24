import { Effect, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineDiskField } from "./MachineDiskField.ts";
import { controlledHub, machine } from "./testFleet.ts";

const field = HtmlLocator.role("combobox");

const disks = ["/", "crates"].map((name) => ({
  name,
  holdsHome: name === "/",
  totalBytes: 100,
  freeBytes: 50,
  purgeableBytes: 0,
}));

const props = { id: "machine-disk", machineId: machine.id, disks } as const;

test(
  "choosing a disk asks the hub to show that disk",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDiskField, {
          ...props,
          figure: { _tag: "FullestDisk" },
        });

        assert.equal(play.root.get(field).props?.value, "fullest");
        yield* play.change(field, { value: "disk:crates" });
        assert.match(yield* Queue.take(sent), {
          tag: "SetMachineDiskFigure",
          payload: { machineId: machine.id, figure: { _tag: "OneDisk", name: "crates" } },
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a chosen disk the machine no longer reports shows as all disks",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(MachineDiskField, {
        ...props,
        figure: { _tag: "OneDisk", name: "unplugged" },
      }).pipe(Effect.provide(hub));

      assert.equal(play.root.get(field).props?.value, "all");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
