import { Effect, Exit, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { machineGroupCommands } from "../fleet/machineGroupCommands.ts";
import { cloud, controlledHub, homelab, unconfirmed, unconfirmedHub } from "../fleet/testFleet.ts";
import { ManageGroups } from "./ManageGroups.ts";

const handle = (name: string) => HtmlLocator.role("button", { name: `Move ${name}` });

const openGroups = HtmlPlay.make(ManageGroups, {
  kind: "machine",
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
  "a second order is saved after the first, even when the dialog closes in between",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      yield* Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const play = yield* openGroups;

          yield* swap(play);
          assert.deepEqual(shown(play), ["Homelab", "Cloud"]);
          yield* swap(play);
          assert.deepEqual(shown(play), ["Cloud", "Homelab"]);
        }).pipe(Effect.scoped);

        const [first, ...early] = yield* Queue.takeAll(sent);
        assert.deepEqual(first.payload, { groupIds: [homelab.id, cloud.id] });
        assert.deepEqual(early, []);

        yield* write({ _tag: "Exit", clientId: 0, requestId: first.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.deepEqual((yield* Queue.take(sent)).payload, { groupIds: [cloud.id, homelab.id] });
      }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(hub))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed save is forgotten once a newer order is saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* openGroups;

        yield* swap(play);
        yield* swap(play);
        yield* swap(play);

        for (const exit of [Exit.die("lost"), Exit.die("lost"), Exit.void]) {
          const { id: requestId } = yield* Queue.take(sent);
          yield* write({ _tag: "Exit", clientId: 0, requestId, exit });
          yield* TestHost.settle;
        }

        assert.deepEqual(shown(play), ["Homelab", "Cloud"]);
        yield* play.expect(Locator.text(unconfirmed)).toBeAbsent();
      }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(hub))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an order that can't be saved goes back and says why",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openGroups;

      yield* swap(play);
      yield* TestHost.settle;
      assert.deepEqual(shown(play), ["Cloud", "Homelab"]);
      yield* play.expect(Locator.text(unconfirmed)).toExist();
    }).pipe(Effect.provide(machineGroupCommands.pipe(Layer.provideMerge(unconfirmedHub())))),
  ),
);
