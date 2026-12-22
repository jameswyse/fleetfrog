import { Effect, Queue, Ref, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { HubRequestFailed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { FleetPage } from "./FleetPage.ts";
import {
  cloud,
  controlledHub,
  fleet,
  homelab,
  live,
  machine,
  testPreferences,
} from "./testFleet.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const link = (name: string) => HtmlLocator.role("link", { name });

const grouped = {
  ...fleet,
  groups: [homelab],
  machines: [
    { ...machine, customName: "nas", groupId: homelab.id },
    {
      ...machine,
      id: MachineId.make("eeeeeeee-0000-4000-8000-000000000000"),
      customName: "laptop",
    },
  ],
};

const openFleet = HtmlPlay.make(FleetPage, { route: AppRoute.Fleet(), owner: null }).pipe(
  Effect.tap(TestHost.settle),
);

const withFleet = <A, E, R>(
  run: (page: {
    readonly play: Effect.Success<typeof openFleet>;
    readonly dashboard: Effect.Success<typeof controlledHub>;
    readonly preferences: Effect.Success<typeof testPreferences>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const dashboard = yield* controlledHub;
    const preferences = yield* testPreferences;
    yield* SubscriptionRef.set(dashboard.state, live(grouped));

    return yield* openFleet.pipe(
      Effect.flatMap((play) => run({ play, dashboard, preferences })),
      Effect.provide([dashboard.hub, preferences.layer]),
    );
  }).pipe(Effect.provide(TestHost.layer()));

test(
  "a view change is saved, and returns to the saved view when saving fails",
  testEffect(() =>
    withFleet(({ play, preferences: { saves, outcome } }) =>
      Effect.gen(function* () {
        const heading = HtmlLocator.role("heading", { name: /Homelab/ });
        const groups = HtmlLocator.role("switch", { name: "Groups" });

        yield* play.click(button("View options"));
        yield* play.click(groups);
        assert.deepEqual(yield* Queue.take(saves), {
          fleet: { ...defaultFleetView, grouped: false },
        });
        yield* play.expect(heading).toBeAbsent();

        yield* Ref.set(outcome, Effect.fail(new HubRequestFailed({ message: "Offline." })));
        yield* play.click(groups);
        yield* play.expect(Locator.text("Not saved. Offline.")).toExist();
        yield* play.expect(heading).toBeAbsent();
      }),
    ),
  ),
);

test(
  "a search is still there after visiting a machine",
  testEffect(() =>
    withFleet(({ play }) =>
      Effect.gen(function* () {
        yield* play.type(HtmlLocator.role("searchbox", { name: "Search machines" }), "nas");
        yield* play.expect(link("laptop")).toBeAbsent();
        play.root.setProps({
          route: AppRoute.Machine({ params: { machineId: machine.id } }),
          owner: null,
        });
        yield* TestHost.settle;
        play.root.setProps({ route: AppRoute.Fleet(), owner: null });
        yield* TestHost.settle;

        assert(play.root.query(link("nas")));
        assert(!play.root.query(link("laptop")));
      }),
    ),
  ),
);

test(
  "every machine returns when the chosen group is deleted in another session",
  testEffect(() =>
    withFleet(({ play, dashboard: { state } }) =>
      Effect.gen(function* () {
        yield* play.click(button(/^Homelab/));
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* SubscriptionRef.set(
          state,
          live({
            ...grouped,
            groups: [],
            machines: grouped.machines.map((each) => ({ ...each, groupId: null })),
          }),
        );

        yield* TestHost.settle;
        assert(play.root.query(link("laptop")));
        assert(play.root.query(link("nas")));
      }),
    ),
  ),
);

test(
  "turning groups off shows every machine, even when one group was chosen",
  testEffect(() =>
    withFleet(({ play }) =>
      Effect.gen(function* () {
        yield* play.click(button(/^Homelab/));
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));

        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(button(/^Homelab/)).toBeAbsent();
        assert(play.root.query(link("nas")));
      }),
    ),
  ),
);

test(
  "hiding empty groups removes the chosen one and shows every machine, but keeps a group whose machines are filtered out",
  testEffect(() =>
    withFleet(({ play, dashboard: { state } }) =>
      Effect.gen(function* () {
        const cloudHeading = HtmlLocator.role("heading", { name: /^Cloud/ });

        yield* SubscriptionRef.set(state, live({ ...grouped, groups: [cloud, homelab] }));
        yield* TestHost.settle;
        yield* play.click(button(/^Cloud/));
        yield* play.expect(cloudHeading).toExist();
        yield* play.expect(link("nas")).toBeAbsent();

        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));

        yield* play.expect(link("nas")).toExist();
        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(cloudHeading).toBeAbsent();
        yield* play.expect(button(/^Cloud/)).toBeAbsent();

        yield* play.type(HtmlLocator.role("searchbox", { name: "Search machines" }), "laptop");
        yield* play.expect(link("nas")).toBeAbsent();
        assert(play.root.query(button(/^Homelab/)));
      }),
    ),
  ),
);

test(
  "the last machine stays visible when a search that hid it can no longer be cleared",
  testEffect(() =>
    withFleet(({ play, dashboard: { state } }) =>
      Effect.gen(function* () {
        yield* play.type(HtmlLocator.role("searchbox", { name: "Search machines" }), "nas");
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* SubscriptionRef.set(
          state,
          live({ ...grouped, machines: grouped.machines.slice(1) }),
        );

        yield* TestHost.settle;
        assert(play.root.query(link("laptop")));
      }),
    ),
  ),
);
