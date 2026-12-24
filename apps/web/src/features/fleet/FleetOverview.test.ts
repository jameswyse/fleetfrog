import { DateTime, Effect, Queue, Ref, Schema, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { HubRequestFailed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultFleetView, type FleetView } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSessionHub } from "../sessions/testSessions.ts";
import { usageCosting } from "../usage/testUsage.ts";
import { FleetPage, FleetRoute } from "./FleetPage.ts";
import {
  cloud,
  controlledHub,
  fleet,
  homelab,
  live,
  machine,
  takeRequest,
  testPreferences,
} from "./testFleet.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const link = (name: string) => HtmlLocator.role("link", { name });

const laptopId = MachineId.make("eeeeeeee-0000-4000-8000-000000000000");
const startedId = MachineId.make("cccccccc-0000-4000-8000-000000000001");

const noFeatures = { repositories: false, sessions: false };

const grouped = {
  ...fleet,
  groups: [homelab],
  machines: [
    { ...machine, customName: "nas", groupId: homelab.id },
    {
      ...machine,
      id: laptopId,
      customName: "laptop",
    },
  ],
};

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: FleetRoute } });

const RoutedFleet = Html.component({
  name: "RoutedFleet",
  props: Schema.Struct({ route: FleetRoute, owner: Schema.NullOr(Schema.String) }),
  model: FleetRoute,
  message: Message,
}).make({
  init: ($) => $.set($.props.route),
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(FleetRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) => FleetPage(h, { props: { route, owner: h.props.owner } }),
});

const searchBox = HtmlLocator.role("searchbox", { name: "Search machines" });
const everyMachine = AppRoute.Fleet();

const openFleet = (route: typeof FleetRoute.Type, owner: string | null) =>
  HtmlPlay.make(RoutedFleet, { route, owner }).pipe(Effect.tap(TestHost.settle));

const withFleet = <A, E, R>(
  run: (page: {
    readonly play: Effect.Success<ReturnType<typeof openFleet>>;
    readonly history: ReturnType<typeof Router.memoryHistory>;
    readonly router: Effect.Success<typeof Router.Router>;
    readonly dashboard: Effect.Success<typeof controlledHub>;
    readonly preferences: Effect.Success<typeof testPreferences>;
    readonly sessions: Effect.Success<typeof testSessionHub>;
  }) => Effect.Effect<A, E, R>,
  {
    route = everyMachine,
    owner = "tester",
    hiddenColumns = [],
    costs = {},
    costsFail = false,
    shown = grouped,
  }: {
    readonly route?: typeof FleetRoute.Type;
    readonly owner?: string | null;
    readonly hiddenColumns?: FleetView["hiddenColumns"];
    readonly costs?: Parameters<typeof usageCosting>[0];
    readonly costsFail?: boolean;
    readonly shown?: Fleet;
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
    const dashboard = yield* controlledHub;
    const preferences = yield* testPreferences;
    yield* SubscriptionRef.update(preferences.state, (saved) => ({
      ...saved,
      fleet: { ...saved.fleet, hiddenColumns },
    }));
    const sessions = yield* testSessionHub;
    yield* Ref.set(sessions.usage, usageCosting(costs));

    if (costsFail) {
      yield* sessions.interruptOnly("Usage");
    }

    yield* SubscriptionRef.set(dashboard.state, live(shown));

    const history = Router.memoryHistory(AppRoute.print(route));

    return yield* Effect.gen(function* () {
      const router = yield* Router.Router;
      const play = yield* openFleet(route, owner);

      return yield* run({ play, history, router, dashboard, preferences, sessions });
    }).pipe(
      Effect.provide([
        dashboard.hub,
        preferences.layer,
        sessions.layer,
        Router.memory({ ...routing, history }),
      ]),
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
          fleet: { ...defaultFleetView, hiddenColumns: [], grouped: false },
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
  "the group, search and filters replace the URL, and return from a machine by its link and by Back",
  testEffect(() =>
    withFleet(({ play, history, router }) =>
      Effect.gen(function* () {
        yield* play.click(button(/^Homelab/));
        yield* play.type(searchBox, "nas");
        yield* play.click(button("Filter"));
        yield* play.click(HtmlLocator.role("checkbox", { name: /^Online/ }));

        const narrowed = AppRoute.Fleet.href({
          search: { group: homelab.id, q: "nas", filters: ["online"] },
        });

        assert.deepEqual(history.entries(), [narrowed]);

        yield* router.navigate(AppRoute.Machine.href({ params: { machineId: machine.id } }));
        yield* TestHost.settle;
        assert.equal(play.root.get(link("All machines")).attrs?.href, narrowed);

        history.go(-1);
        yield* TestHost.settle;
        assert(play.root.query(link("nas")));
        assert(!play.root.query(link("laptop")));
        assert.equal(play.root.get(searchBox).props?.value, "nas");
      }),
    ),
  ),
);

test(
  "a link opens Fleet with its group, search and filters, and showing all machines clears them",
  testEffect(() =>
    withFleet(
      ({ play, history }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.text("No machines match.")).toExist();
          assert.equal(play.root.get(searchBox).props?.value, "nas");
          assert.equal(play.root.get(button(/^Homelab/)).attrs?.["aria-pressed"], "true");
          assert(play.root.query(button("Filter, 1 active")));

          yield* play.click(button("Show all machines"));
          yield* play.expect(link("laptop")).toExist();
          yield* play.expect(link("nas")).toExist();
          assert.deepEqual(history.entries(), [AppRoute.Fleet.href()]);
        }),
      { route: AppRoute.Fleet({ search: { group: homelab.id, q: "nas", filters: ["offline"] } }) },
    ),
  ),
);

test(
  "a row names the disk its figure is for, and any other disk that is nearly full, in both densities",
  testEffect(() =>
    withFleet(({ play, dashboard, preferences }) =>
      Effect.gen(function* () {
        const disk = { holdsHome: false, totalBytes: 4e12, purgeableBytes: 0 };

        yield* SubscriptionRef.set(
          dashboard.state,
          live({
            ...fleet,
            machines: [
              {
                ...machine,
                diskFigure: { _tag: "OneDisk", name: "crates" },
                usage: {
                  cpuUsedShare: null,
                  memoryUsedBytes: null,
                  disks: [
                    { ...disk, name: "crates", freeBytes: 2e12 },
                    { ...disk, name: "plums", freeBytes: 2e11 },
                  ],
                  loadAverage: [0, 0, 0],
                  sampledAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
                },
              },
            ],
          }),
        );

        for (const compact of [false, true]) {
          yield* SubscriptionRef.update(preferences.state, (saved) => ({
            ...saved,
            fleet: { ...saved.fleet, compact },
          }));
          yield* TestHost.settle;
          assert(play.root.query(Locator.text("crates, 2 of 4 TB")));
          assert(play.root.query(Locator.text("plums is 95% full")));
        }
      }),
    ),
  ),
);

test(
  "network speed and temperature show once someone chooses them, with a dash where a machine reports neither",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          const speeds = Locator.text("2.4 MB/s received, 48 KB/s sent");

          yield* play.expect(link("nas")).toExist();
          yield* play.expect(speeds).toBeAbsent();

          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("checkbox", { name: "Network" }));
          yield* play.click(HtmlLocator.role("checkbox", { name: "Temperature" }));

          yield* play.expect(Locator.inside(link("nas"), speeds)).toExist();
          assert.match(Locator.textOf(play.root.get(link("nas"))), /CPU temperature 61°C/);

          for (const reading of ["Network", "CPU temperature"]) {
            yield* play
              .expect(Locator.inside(link("laptop"), Locator.text(`${reading} –not reported`)))
              .toExist();
          }
        }),
      {
        hiddenColumns: defaultFleetView.hiddenColumns,
        shown: {
          ...grouped,
          machines: grouped.machines.map((each) =>
            each.id === machine.id
              ? {
                  ...each,
                  usage: {
                    cpuUsedShare: 0.5,
                    memoryUsedBytes: null,
                    disks: [],
                    loadAverage: [0, 0, 0],
                    networkSpeed: { receivedBytesPerSecond: 2_400_000, sentBytesPerSecond: 48_000 },
                    cpuCelsius: 61,
                    sampledAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
                  },
                }
              : each,
          ),
        },
      },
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
  "a link to a group shows only its machines to someone who has groups off, until they choose All",
  testEffect(() =>
    withFleet(({ play, router }) =>
      Effect.gen(function* () {
        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
        yield* router.navigate(AppRoute.Fleet.href({ search: { group: homelab.id } }));

        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.expect(link("nas")).toExist();
        yield* play.expect(button(/^Homelab/)).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(HtmlLocator.role("heading", { name: /^Homelab/ })).toExist();

        yield* play.click(button(/^All/));
        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(button(/^Homelab/)).toBeAbsent();
        assert.equal(router.location().url, AppRoute.Fleet.href());
      }),
    ),
  ),
);

test(
  "hiding empty groups shows every machine until the chosen one is back, but keeps a group whose machines are filtered out",
  testEffect(() =>
    withFleet(({ play, history, dashboard: { state } }) =>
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
        assert.deepEqual(history.entries(), [AppRoute.Fleet.href({ search: { group: cloud.id } })]);

        yield* play.type(searchBox, "laptop");
        yield* play.expect(link("nas")).toBeAbsent();
        assert(play.root.query(button(/^Homelab/)));

        yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));
        yield* play.expect(button(/^Cloud/)).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(link("laptop")).toBeAbsent();
      }),
    ),
  ),
);

test(
  "the last machine stays visible when a search that hid it can no longer be cleared",
  testEffect(() =>
    withFleet(({ play, dashboard: { state } }) =>
      Effect.gen(function* () {
        yield* play.type(searchBox, "nas");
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

const costs = { [machine.id]: { "2026-09-01": 5 }, [laptopId]: { "2026-09-01": 20 } };

test(
  "machines sorted by cost start with the most expensive, on Fleet and beside a machine",
  testEffect(() =>
    withFleet(
      ({ play, router }) =>
        Effect.gen(function* () {
          const listed = () =>
            play.root
              .all(HtmlLocator.role("link", { name: /^(nas|laptop)$/ }))
              .map(({ attrs }) => attrs?.["aria-label"]);

          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
          yield* play.expect(Locator.text("$20.00", { exact: true })).toExist();
          assert.deepEqual(listed(), ["nas", "laptop"]);

          yield* play.click(button("Sort by Cost"));
          assert.deepEqual(listed(), ["laptop", "nas"]);

          yield* router.navigate(AppRoute.Machine.href({ params: { machineId: machine.id } }));
          yield* TestHost.settle;
          assert.deepEqual(listed(), ["laptop", "nas"]);
        }),
      { costs },
    ),
  ),
);

test(
  "costs that can't be read say so, and don't look like machines that cost nothing",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.sync(() => {
          assert.equal(play.root.all(Locator.text("Cost unavailable", { exact: true })).length, 2);
          assert.equal(play.root.query(Locator.text("No usage counted")), undefined);
        }),
      { costs, costsFail: true },
    ),
  ),
);

test(
  "costs that couldn't be refreshed keep their figures and say they may be out of date",
  testEffect(() =>
    withFleet(
      ({ play, sessions }) =>
        Effect.gen(function* () {
          const outOfDate = Locator.text("This may be out of date.");

          yield* play.expect(Locator.text("$20.00", { exact: true })).toExist();
          assert.equal(play.root.query(outOfDate), undefined);

          yield* sessions.interruptOnly("Usage");
          yield* TestClock.adjust("1 minute");
          yield* TestHost.settle;
          assert.equal(play.root.all(outOfDate).length, 2);
          yield* play.expect(Locator.text("$20.00", { exact: true })).toExist();
        }),
      { costs },
    ),
  ),
);

test(
  "hiding Cost stops reading usage",
  testEffect(() =>
    withFleet(({ play, sessions: { requests } }) =>
      Effect.gen(function* () {
        const reads = requests.length;

        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("checkbox", { name: "Cost" }));
        yield* play.expect(button("Sort by Cost")).toBeAbsent();
        yield* TestClock.adjust("5 minutes");
        assert.equal(requests.length, reads);
      }),
    ),
  ),
);

test(
  "opening Fleet with Cost already hidden reads no usage",
  testEffect(() =>
    withFleet(
      ({ play, sessions: { requests } }) =>
        Effect.gen(function* () {
          yield* play.expect(link("nas")).toExist();
          yield* TestClock.adjust("5 minutes");
          assert.deepEqual(requests, []);
        }),
      { hiddenColumns: ["cost"] },
    ),
  ),
);

test(
  "a dashboard without sign-in offers no costs",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.expect(button("Sort by Disk")).toExist();
          yield* play.expect(button("Sort by Cost")).toBeAbsent();

          yield* play.click(button("View options"));
          yield* play.expect(HtmlLocator.role("checkbox", { name: "Disk" })).toExist();
          assert.equal(play.root.query(HtmlLocator.role("checkbox", { name: "Cost" })), undefined);
        }),
      { owner: null },
    ),
  ),
);

test(
  "a section whose machines have neither feature drops their headings and cells, and the others keep theirs",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.expect(link("nas")).toExist();
          assert.equal(play.root.all(button("Sort by CPU")).length, 2);
          assert.equal(play.root.all(button("Sort by Repos")).length, 1);
          assert.equal(play.root.all(button("Sort by Cost")).length, 1);
          assert.equal(play.root.all(Locator.text("No repos")).length, 1);
          assert.equal(play.root.query(Locator.text("$5.00")), undefined);
        }),
      {
        costs,
        shown: {
          ...grouped,
          machines: grouped.machines.map((each) =>
            each.id === machine.id ? { ...each, features: noFeatures } : each,
          ),
        },
      },
    ),
  ),
);

test(
  "a fleet with no sessions anywhere offers no Cost column or sort",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.click(button("View options"));
          yield* play.expect(HtmlLocator.role("checkbox", { name: "Repos" })).toExist();
          assert.equal(play.root.query(HtmlLocator.role("checkbox", { name: "Cost" })), undefined);
          assert.equal(play.root.query(button("Sort by Cost")), undefined);
          assert.equal(play.root.query(HtmlLocator.role("option", { name: "Cost" })), undefined);
        }),
      {
        costs,
        shown: {
          ...grouped,
          machines: grouped.machines.map((each) => ({
            ...each,
            features: { repositories: true, sessions: false },
          })),
        },
      },
    ),
  ),
);

test(
  "live figures change in place, while row order and screen readers keep the last minute's",
  testEffect(() => {
    const using = (cpuUsedShare: number | null) => ({
      cpuUsedShare,
      memoryUsedBytes: null,
      loadAverage: [0, 0, 0] as const,
    });

    const stored = (cpu: number | null) => ({
      ...using(cpu),
      disks: [],
      sampledAt: machine.pairedAt,
    });

    const measured = (celsius: number, received: number) => ({
      cpuCelsius: celsius,
      networkSpeed: { receivedBytesPerSecond: received, sentBytesPerSecond: 48_000 },
    });

    const busy = {
      ...machine,
      customName: "busy",
      usage: { ...stored(0.9), ...measured(61, 2_400_000) },
    };

    const idle = { ...machine, id: laptopId, customName: "idle", usage: stored(0.1) };
    const started = { ...machine, id: startedId, customName: "started", usage: stored(null) };

    return withFleet(
      ({ play, dashboard, preferences }) =>
        Effect.gen(function* () {
          yield* SubscriptionRef.update(preferences.state, (saved) => ({
            ...saved,
            fleet: { ...saved.fleet, sort: { by: "cpu" as const, descending: true } },
          }));
          const { id } = yield* takeRequest(dashboard.sent, "WatchLiveReadings");

          yield* dashboard.write({
            _tag: "Chunk",
            clientId: 0,
            requestId: id,
            values: [
              {
                at: machine.pairedAt,
                changed: [
                  {
                    machineId: busy.id,
                    usage: { ...using(0.05), ...measured(72, 9_600_000) },
                    stopped: false,
                  },
                  { machineId: idle.id, usage: using(0.95), stopped: false },
                  { machineId: started.id, usage: using(0.4), stopped: false },
                ],
              },
            ],
          });
          yield* TestHost.settle;

          const rows = play.root.all(HtmlLocator.role("link", { name: /^(?:busy|idle|started)$/ }));

          assert.deepEqual(
            rows.map((row) => /CPU (\S+%(?:no reading)?)/.exec(Locator.textOf(row))?.[1]),
            ["5%90%", "95%10%", "40%no reading"],
          );

          const shown = Locator.textOf(play.root.get(link("busy")));
          assert.match(shown, /2\.4 MB\/s received, 48 KB\/s sent9\.6 MB\/s/);
          assert.match(shown, /61°C72°C/);
        }),
      { shown: { ...fleet, machines: [started, idle, busy] } },
    );
  }),
);
