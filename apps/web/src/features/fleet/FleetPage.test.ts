import { Effect, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetPage } from "./FleetPage.ts";
import { at, offline, machine, fleet, live, unconfirmedHub } from "./testFleet.ts";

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

const withoutUpdates = {
  ...machine,
  connection: {
    _tag: "Online",
    since: at,
    capabilities: { allowedTiers: ["git"], policyReadable: true, updatesItself: true },
  },
} as const;

test(
  "an old agent the hub can't update is out of date, without an update on offer",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(FleetPage, { route: AppRoute.Fleet(), owner: null });

      yield* play.expect(Locator.text("Agent out of date")).toExist();
      assert.equal(play.root.query(HtmlLocator.role("button", { name: /^Update/ })), undefined);
    }).pipe(
      Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines: [withoutUpdates] })))),
    ),
  ),
);

test(
  "the fleet follows disconnects and reconnects",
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
        assert.equal(play.root.query(link), undefined);
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state))));
    }),
  ),
);

test(
  "closing the comparison returns to the machine it was opened from",
  testEffect(() =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      const opened = { params: { machineId: machine.id }, search: { range: "week" } } as const;

      const play = yield* HtmlPlay.make(FleetPage, {
        route: AppRoute.Machine({ ...opened, search: { ...opened.search, compare: true } }),
        owner: null,
      });

      yield* play.expect(HtmlLocator.role("heading", { name: "FleetFrog agent" })).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Close" }));
      assert.equal(router.location().url, AppRoute.Machine.href(opened));
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
