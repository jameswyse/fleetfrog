import { Effect, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { ManageGroups } from "./ManageGroups.ts";
import { cloud, controlledHub, fleet, homelab, unconfirmed, unconfirmedHub } from "./testFleet.ts";

const handle = (name: string) => HtmlLocator.role("button", { name: `Move ${name}` });

const openGroups = HtmlPlay.make(ManageGroups, {
  fleet: { ...fleet, groups: [cloud, homelab] },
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
  "each new order shows at once and is sent without waiting for the one before it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* openGroups;

        yield* swap(play);
        assert.deepEqual(shown(play), ["Homelab", "Cloud"]);
        yield* swap(play);
        assert.deepEqual(shown(play), ["Cloud", "Homelab"]);

        const requests = yield* Queue.takeAll(sent);
        assert.deepEqual(
          requests.map(({ payload }) => payload),
          [{ groupIds: [homelab.id, cloud.id] }, { groupIds: [cloud.id, homelab.id] }],
        );
      }).pipe(Effect.provide(hub));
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
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
