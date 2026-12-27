import { Effect, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { machineGroupCommands } from "../fleet/machineGroupCommands.ts";
import { sandboxGroup } from "../fleet/sandboxGroup.ts";
import { cloud, controlledHub, homelab, unconfirmed, unconfirmedHub } from "../fleet/testFleet.ts";
import { MachineOptions } from "./GroupOptions.ts";

const handle = (name: string) => HtmlLocator.role("button", { name: `Move ${name}` });

const openGroups = HtmlPlay.make(MachineOptions, {
  dialog: { _tag: "Manage" },
  view: defaultFleetView,
  columns: [],
  groups: [cloud, homelab],
  members: [],
});

type Groups = Effect.Success<typeof openGroups>;

const swap = Effect.fnUntraced(function* (play: Groups) {
  yield* play.click(handle("Homelab"));
  yield* play.click(handle("Cloud"));
});

const shown = ({ root }: Groups) =>
  root
    .all(HtmlLocator.role("listitem"))
    .map((row) => /Cloud|Homelab/.exec(Locator.textOf(row))?.[0]);

test(
  "a group being moved by its handle says where it is",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openGroups;
      const said = () => play.root.all(HtmlLocator.role("status")).map(Locator.textOf).join(" ");

      yield* play.click(handle("Homelab"));
      assert.match(said(), /Homelab.*position 2 of 2/);
      yield* play.keydown(handle("Homelab"), "ArrowUp");
      assert.match(said(), /Homelab.*position 1 of 2/);
    }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(unconfirmedHub())))),
  ),
);

test(
  "a failed save explains why and keeps the draft order",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openGroups;

      yield* swap(play);
      yield* play.click(HtmlLocator.role("button", { name: "Apply" }));
      yield* TestHost.settle;
      assert.deepEqual(shown(play).slice(0, 2), ["Homelab", "Cloud"]);
      yield* play.expect(Locator.text(unconfirmed)).toExist();
    }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(unconfirmedHub())))),
  ),
);

test(
  "a built-in group takes a place among the others, and nobody can edit it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineOptions, {
          dialog: { _tag: "Manage" },
          view: defaultFleetView,
          columns: [],
          groups: [cloud, homelab],
          members: [],
          builtIn: { group: sandboxGroup, before: null, count: "1 awake", source: "From Boat" },
        });

        yield* play.expect(HtmlLocator.role("button", { name: "Edit Homelab" })).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Edit Cloud sandboxes" }))
          .toBeAbsent();

        yield* play.click(handle("Cloud sandboxes"));
        yield* play.click(handle("Homelab"));

        assert.equal(yield* Queue.size(sent), 0);
        yield* play.click(HtmlLocator.role("button", { name: "Apply" }));
        assert.match((yield* Queue.take(sent)).payload, {
          expected: { sandboxesBefore: null },
          next: { groups: [cloud, homelab], sandboxesBefore: homelab.id },
        });
      }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(hub))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
