import { Effect, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetPage } from "./FleetPage.ts";
import { offline, machine, fleet, live, unconfirmedHub, unconfirmed } from "./testFleet.ts";

test(
  "adding a machine is available before the hub reports its machines",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetPage, { route: AppRoute.Fleet(), owner: null });
      const add = play.root.get(HtmlLocator.role("link", { name: "Add machine" }));

      assert.equal(add.attrs?.href, "/fleet/pair");
    }).pipe(Effect.provide(unconfirmedHub(Stream.never))),
  ),
);

test(
  "the row links to the paired machine even before its first connection",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetPage, { route: AppRoute.Fleet(), owner: null });
      const row = HtmlLocator.role("link", { name: "studio" });

      yield* play.expect(row).toExist();
      yield* play.expect(Locator.text("Never connected")).toExist();
      assert.equal(play.root.get(row).attrs?.href, "/fleet/" + offline.id);
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines: [offline] }))))),
  ),
);

test(
  "the fleet shows an unconfirmed update and follows disconnects and reconnects",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make(live({ ...fleet, machines: [] }));
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(FleetPage, { route: AppRoute.Fleet(), owner: null });
        const link = HtmlLocator.role("link", { name: "studio" });
        yield* play.expect(link).toBeAbsent();
        yield* SubscriptionRef.set(
          state,
          live({
            ...fleet,
            machines: [
              machine,
              {
                ...offline,
                customName: "Laptop",
                connection: { _tag: "Offline", lastSeenAt: machine.pairedAt },
              },
            ],
          }),
        );
        yield* play.expect(HtmlLocator.role("link", { name: "Laptop" })).toExist();
        yield* play.expect(link).toExist();
        yield* play.click(HtmlLocator.role("button", { name: /Update 1 agent/ }));
        assert(play.root.query(Locator.text(unconfirmed)));
        yield* SubscriptionRef.set(
          state,
          live({ ...fleet, machines: [{ ...machine, connection: offline.connection }] }),
        );
        yield* play.expect(Locator.text("Never connected")).toExist();
        yield* SubscriptionRef.set(
          state,
          live({ ...fleet, machines: [{ ...machine, customName: "Workshop" }] }),
        );
        yield* play.expect(HtmlLocator.role("link", { name: "Workshop" })).toExist();
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state))));
    }),
  ),
);
