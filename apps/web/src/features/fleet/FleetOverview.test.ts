import { DateTime, Effect, Exit, Queue, Ref, Schema, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { HubRequestFailed } from "#/rpc/Hub.ts";
import { besideToasts } from "#/ui/testToasts.ts";
import { Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testAlert } from "../alerts/testAlerts.ts";
import { testSessionHub } from "../sessions/testSessions.ts";
import { usageCosting } from "../usage/testUsage.ts";
import { FleetPage, FleetRoute } from "./FleetPage.ts";
import { fleetUtilization } from "./fleetUtilization.ts";
import { applyReadings } from "./liveReadings.ts";
import { sandboxGroup } from "./sandboxGroup.ts";
import {
  cloud,
  controlledHub,
  fleet,
  homelab,
  live,
  machine,
  offline,
  takeRequest,
  testPreferences,
} from "./testFleet.ts";
import { boat, boatReading, compost, exeDev, onlyBoat } from "./testSandboxes.ts";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { FleetView } from "@fleetfrog/protocol/domain/preferences";
import type { CloudSandboxesStatus } from "@fleetfrog/protocol/domain/sandbox";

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
  view: (h, route) => besideToasts(h, FleetPage(h, { props: { route, owner: h.props.owner } })),
});

const searchBox = HtmlLocator.role("searchbox", { name: "Search machines" });
const everyMachine = AppRoute.Fleet();

const openFleet = (route: typeof FleetRoute.Type, owner: string | null) =>
  HtmlPlay.make(RoutedFleet, { route, owner }).pipe(Effect.tap(TestHost.settle));

const notAdmin = Exit.fail(new Forbidden());

const withFleet = <A, E, R>(
  run: (page: {
    readonly play: Effect.Success<ReturnType<typeof openFleet>>;
    readonly history: ReturnType<typeof Router.memoryHistory>;
    readonly router: Effect.Success<typeof Router.Router>;
    readonly dashboard: Effect.Success<typeof controlledHub>;
    readonly preferences: Effect.Success<typeof testPreferences>;
    readonly sessions: Effect.Success<typeof testSessionHub>;
    readonly answerSandboxes: (
      status: CloudSandboxesStatus,
    ) => Effect.Effect<void, Effect.Error<typeof TestHost.settle>, TestHost.TestHost>;
  }) => Effect.Effect<A, E, R>,
  {
    route = everyMachine,
    owner = "tester",
    hiddenColumns = [],
    costs = {},
    costsFail = false,
    shown = grouped,
    sandboxes = { connected: [], before: null },
    alerts = [],
  }: {
    readonly route?: typeof FleetRoute.Type;
    readonly owner?: string | null;
    readonly hiddenColumns?: FleetView["hiddenColumns"];
    readonly costs?: Parameters<typeof usageCosting>[0];
    readonly costsFail?: boolean;
    readonly shown?: Fleet;
    readonly sandboxes?: CloudSandboxesStatus | typeof notAdmin;
    readonly alerts?: ReadonlyArray<ActiveAlert>;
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
    yield* SubscriptionRef.set(dashboard.alerts, alerts);

    const history = Router.memoryHistory(AppRoute.print(route));

    return yield* Effect.gen(function* () {
      const router = yield* Router.Router;
      const play = yield* openFleet(route, owner);
      const watching = owner === null ? null : yield* Queue.take(dashboard.sent);

      const answerSandboxes = Effect.fnUntraced(function* (answer: typeof sandboxes) {
        if (watching === null) {
          return;
        }

        const reply = { clientId: 0, requestId: watching.id } as const;

        yield* dashboard.write(
          Exit.isExit(answer)
            ? { ...reply, _tag: "Exit", exit: answer }
            : { ...reply, _tag: "Chunk", values: [answer] },
        );
        yield* TestHost.settle;
      });

      yield* answerSandboxes(sandboxes);

      return yield* run({
        play,
        history,
        router,
        dashboard,
        preferences,
        sessions,
        answerSandboxes,
      });
    }).pipe(
      Effect.provide([
        dashboard.hub,
        preferences.layer,
        sessions.ownerLayer,
        Router.memory({ ...routing, history }),
      ]),
    );
  }).pipe(Effect.provide(TestHost.layer()));

const panel = HtmlLocator.role("region", { name: "Fleet stats" });

test(
  "the first machine prompt has no stats panel",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.text("No machines yet")).toExist();
          assert(!play.root.query(panel));
        }),
      { shown: { ...fleet, machines: [] } },
    ),
  ),
);

for (const count of [1, 30]) {
  test(
    `the stats show ${count} machines before any reports arrive`,
    testEffect(() =>
      withFleet(
        ({ play }) =>
          Effect.gen(function* () {
            yield* play.expect(button("Stats")).toBeAbsent();
            assert.equal(play.root.all(Locator.attr("aria-label", /: online$/)).length, count);
            assert.deepEqual(play.root.all(Locator.className("fleet-total")).map(Locator.textOf), [
              `${count}/${count} online`,
              "–",
              "–",
              "–",
            ]);
          }),
        {
          shown: {
            ...fleet,
            machines: Array.from({ length: count }, (_, index) => ({
              ...machine,
              id: MachineId.make(`aaaaaaab-0000-4000-8000-${String(index).padStart(12, "0")}`),
              customName: `node-${index}`,
            })),
          },
        },
      ),
    ),
  );
}

test(
  "the stats show a bar for each machine in table order, and update when one goes offline",
  testEffect(() =>
    withFleet(({ play, dashboard }) =>
      Effect.gen(function* () {
        const bars = () =>
          play.root
            .all(Locator.attr("aria-label", /: (online|offline)$/))
            .map(({ attrs }) => [attrs?.["aria-label"], attrs?.href]);

        const nasPage = AppRoute.Machine.href({ params: { machineId: machine.id } });
        const laptopPage = AppRoute.Machine.href({ params: { machineId: laptopId } });

        yield* play.expect(Locator.text("2 of 2 machines online")).toExist();
        assert.deepEqual(bars(), [
          ["nas: online", nasPage],
          ["laptop: online", laptopPage],
        ]);

        const [nas, laptop] = grouped.machines;
        assert(nas && laptop);
        yield* SubscriptionRef.set(
          dashboard.state,
          live({
            ...grouped,
            machines: [nas, { ...laptop, connection: offline.connection }],
          }),
        );
        yield* TestHost.settle;
        yield* play.expect(Locator.text("1 of 2 machines online")).toExist();
        assert.deepEqual(bars(), [
          ["nas: online", nasPage],
          ["laptop: offline", laptopPage],
        ]);
      }),
    ),
  ),
);

test(
  "the whole fleet stays in the stats through group and search changes, excluding guest capacity",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          const figures = () => Locator.textOf(play.root.get(panel));
          const all = figures();
          assert.contains(all, "2 of 3 machines online");
          assert.contains(all, "1 of 2");
          assert.contains(all, "2 TB");
          yield* play.click(button(/^Homelab\d/));
          assert.equal(figures(), all);
          yield* play.type(searchBox, "guest");
          yield* play.expect(link("guest")).toExist();
          assert.equal(figures(), all);
          yield* play.type(searchBox, "missing");
          yield* play.expect(Locator.text("No machines match.")).toExist();
          assert.equal(figures(), all);
        }),
      {
        shown: {
          ...grouped,
          machines: [
            { ...machine, customName: "guest", groupId: homelab.id, includeInFleetStats: false },
            { ...machine, id: laptopId, customName: "laptop" },
            {
              ...offline,
              groupId: homelab.id,
              usage: {
                sampledAt: machine.pairedAt,
                cpuUsedShare: null,
                memoryUsedBytes: null,
                loadAverage: [0, 0, 0],
                disks: [
                  {
                    name: "/",
                    holdsHome: true,
                    totalBytes: 2e12,
                    freeBytes: 1e12,
                    purgeableBytes: 0,
                  },
                ],
              },
            },
          ],
        },
      },
    ),
  ),
);

test(
  "the first machine group can be created in View options",
  testEffect(() =>
    withFleet(
      ({ play, dashboard: { sent } }) =>
        Effect.gen(function* () {
          yield* play.expect(button("New group")).toBeAbsent();
          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
          yield* play.click(button("New group"));
          yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), "Garden");
          yield* play.click(button("Apply"));
          const { payload } = yield* takeRequest(sent, "SaveMachineGroups");
          assert(payload && "next" in payload);
          assert.deepEqual(
            payload.next.groups.map(({ name }) => name),
            ["Garden"],
          );
        }),
      { shown: fleet },
    ),
  ),
);

test(
  "changing row height saves only that preference and leaves focus on the chosen button",
  testEffect(() =>
    withFleet(({ play, preferences: { saves } }) =>
      Effect.gen(function* () {
        const compact = button("Compact");
        yield* play.expect(button("Regular")).toHaveAttribute("aria-pressed", "true");
        yield* play.click(compact);
        assert.deepEqual(yield* Queue.take(saves), { fleet: { compact: true } });
        yield* play.expect(compact).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(compact).toBeFocused();
        yield* play.click(compact);
        yield* play.expectIgnored();
        assert.equal(yield* Queue.size(saves), 0);
      }),
    ),
  ),
);

test(
  "a view change is saved, and returns to the saved view when saving fails",
  testEffect(() =>
    withFleet(({ play, preferences: { saves, outcome } }) =>
      Effect.gen(function* () {
        const heading = HtmlLocator.role("heading", { name: /Homelab/ });
        const groups = HtmlLocator.role("switch", { name: "Groups" });

        yield* play.click(button("View options"));
        yield* play.click(groups);
        yield* play.click(button("Apply"));
        assert.deepEqual(yield* Queue.take(saves), {
          fleet: { grouped: false },
        });
        yield* play.expect(heading).toBeAbsent();

        yield* Ref.set(outcome, Effect.fail(new HubRequestFailed({ message: "Offline." })));
        yield* play.click(button("View options"));
        yield* play.click(groups);
        yield* play.click(button("Apply"));
        yield* play.expect(Locator.text("Not saved. Offline.")).toExist();
        yield* play.expect(heading).toBeAbsent();
      }),
    ),
  ),
);

test(
  "a column moved with the keyboard moves in the headings and the rows, and the order is saved",
  testEffect(() =>
    withFleet(({ play, preferences: { saves } }) =>
      Effect.gen(function* () {
        const network = button("Move Network");

        yield* play.click(button("View options"));
        yield* play.click(network);
        yield* play.keydown(network, "Home");
        yield* play.keydown(network, "ArrowDown");
        yield* play.click(network);
        yield* play.click(button("Apply"));

        assert.deepEqual((yield* Queue.take(saves)).fleet?.columnOrder, [
          "status",
          "network",
          "cpu",
          "memory",
          "disk",
          "temperature",
          "uptime",
          "repositories",
          "cost",
        ]);

        const headings = play.root
          .all(button(/^Sort by (Status|CPU|Memory|Network)$/))
          .map(Locator.textOf);

        assert.deepEqual(headings.slice(0, 4), ["Status", "Network", "CPU", "Memory"]);
        assert.match(
          Locator.textOf(play.root.get(HtmlLocator.role("link", { name: "nas" }))),
          /Network.*CPU.*Memory/s,
        );
      }),
    ),
  ),
);

test(
  "the group, search and filters replace the URL, and return from a machine by its link and by Back",
  testEffect(() =>
    withFleet(({ play, history, router }) =>
      Effect.gen(function* () {
        yield* play.click(button(/^Homelab\d/));
        yield* play.type(searchBox, "nas");
        yield* play.click(button(/^Filters/));
        yield* play.click(button("Connection"));
        yield* play.click(button(/^Online/));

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
          assert.equal(play.root.get(button(/^Homelab\d/)).attrs?.["aria-pressed"], "true");
          assert(play.root.query(button("Filters, 2 active")));

          yield* play.click(button("Show all machines"));
          yield* play.expect(link("laptop")).toExist();
          yield* play.expect(link("nas")).toExist();
          assert.deepEqual(history.entries(), [AppRoute.Fleet.href()]);
        }),
      { route: AppRoute.Fleet({ search: { group: homelab.id, q: "nas", filters: ["offline"] } }) },
    ),
  ),
);

const raspberryPi = {
  os: "Debian 13",
  model: { name: "Raspberry Pi 4 Model B Rev 1.5", detail: null },
  kind: null,
  hypervisor: null,
  architecture: "arm64",
  cpu: { model: "Cortex-A72", cores: 4 },
  memoryBytes: 4 * 1024 ** 3,
  bootedAt: machine.pairedAt,
  versions: { git: null },
};

const pi = {
  ...machine,
  customName: "pi",
  info: { ...machine.info, agentVersion: fleet.hubVersion, system: raspberryPi },
};

test("each percentage weights the readings shown for included online machines", () => {
  const pool = {
    name: "pool",
    holdsHome: true,
    totalBytes: 100,
    freeBytes: 20,
    purgeableBytes: 10,
  };

  const small = {
    ...pi,
    usage: {
      sampledAt: DateTime.makeUnsafe("2026-08-31T23:45:00Z"),
      cpuUsedShare: 1,
      memoryUsedBytes: 4 * 1024 ** 3,
      disks: [pool, { ...pool, name: "guest", thinPool: "pool" }],
    },
  };

  const large = {
    ...pi,
    id: laptopId,
    info: {
      ...pi.info,
      system: {
        ...raspberryPi,
        cpu: { ...raspberryPi.cpu, cores: 12 },
        memoryBytes: 16 * 1024 ** 3,
      },
    },
    usage: {
      ...small.usage,
      cpuUsedShare: 0,
      memoryUsedBytes: 0,
      disks: [{ ...pool, totalBytes: 900, freeBytes: 900, purgeableBytes: 0 }],
    },
  };

  const disconnected = { ...small, connection: offline.connection };

  assert.deepEqual(
    fleetUtilization(
      [small, large, disconnected, { ...small, includeInFleetStats: false }, pi],
      new Map(),
    ),
    { cpu: 0.25, memory: 0.2, disk: 0.07 },
  );
  assert.deepEqual(fleetUtilization([disconnected], new Map()), {
    cpu: null,
    memory: null,
    disk: null,
  });

  const beforeFirstReport = applyReadings(new Map(), {
    at: machine.pairedAt,
    changed: [{ machineId: pi.id, usage: small.usage, stopped: false }],
  });

  assert.deepEqual(fleetUtilization([pi], beforeFirstReport), {
    cpu: null,
    memory: null,
    disk: null,
  });
  assert.deepEqual(
    fleetUtilization(
      [
        {
          ...small,
          diskFigure: { _tag: "OneDisk", name: "data" },
          usage: { ...small.usage, disks: [pool, { ...pool, name: "data", freeBytes: 80 }] },
        },
      ],
      new Map(),
    ),
    { cpu: 1, memory: 1, disk: 0.1 },
  );
  assert.deepEqual(
    fleetUtilization([{ ...small, usage: { ...small.usage, cpuUsedShare: null } }], new Map()),
    { cpu: null, memory: 1, disk: 0.7 },
  );
});

test(
  "the meters follow the displayed row every two seconds, including when updates pause",
  testEffect(() =>
    withFleet(
      ({ play, dashboard }) =>
        Effect.gen(function* () {
          const { id } = yield* takeRequest(dashboard.sent, "WatchLiveReadings");

          const send = (cpuUsedShare: number, { stopped = false } = {}) =>
            dashboard.write({
              _tag: "Chunk",
              clientId: 0,
              requestId: id,
              values: [
                {
                  at: machine.pairedAt,
                  changed: [
                    {
                      machineId: pi.id,
                      usage: { cpuUsedShare, memoryUsedBytes: 1024 ** 3 },
                      stopped,
                    },
                  ],
                },
              ],
            });

          const meters = () => play.root.all(Locator.className("fleet-meter")).map(Locator.textOf);

          yield* send(0.9);
          yield* TestHost.settle;
          yield* TestClock.adjust("1 second");
          yield* send(0.1);
          yield* TestHost.settle;
          assert.deepEqual(meters(), ["–No current reading", "–No current reading"]);
          yield* TestClock.adjust("1 second");
          yield* TestHost.settle;
          assert.deepEqual(meters(), [
            "10% used by reporting machines",
            "25% used by reporting machines",
          ]);
          yield* send(0.4, { stopped: true });
          yield* TestHost.settle;
          yield* TestClock.adjust("2 seconds");
          yield* TestHost.settle;
          assert.contains(Locator.textOf(play.root.get(link("pi"))), "40%");
          assert.deepEqual(meters(), [
            "40% used by reporting machines",
            "25% used by reporting machines",
          ]);
        }),
      {
        shown: {
          ...fleet,
          machines: [
            {
              ...pi,
              usage: {
                sampledAt: machine.pairedAt,
                cpuUsedShare: null,
                memoryUsedBytes: null,
                disks: [],
              },
            },
          ],
        },
      },
    ),
  ),
);

const steadyPi = {
  ...pi,
  info: {
    ...pi.info,
    system: { ...raspberryPi, bootedAt: DateTime.makeUnsafe("2026-08-31T22:00:00Z") },
  },
};

const uptimeRows: ReadonlyArray<{
  title: string;
  hiddenColumns: FleetView["hiddenColumns"];
  online: RegExp;
  offline: RegExp;
}> = [
  {
    title: "Uptime has its own column and Status leaves it out",
    hiddenColumns: [],
    online: /Online.*Uptime 1 day/s,
    offline: /Offline.*1 hour ago.*Uptime –/s,
  },
  {
    title: "Status shows uptime when the Uptime column is hidden",
    hiddenColumns: ["uptime"],
    online: /Online.*Up 1 day 2 hr/s,
    offline: /Offline.*1 hour ago/s,
  },
  {
    title: "Uptime shows beside a name that marks the status",
    hiddenColumns: ["status"],
    online: /Online\. .*Uptime 1 day/s,
    offline: /Offline, seen 1 hour ago.*Uptime –/s,
  },
];

for (const { title, hiddenColumns, online, offline: seen } of uptimeRows) {
  test(
    title,
    testEffect(() =>
      withFleet(
        ({ play }) =>
          Effect.sync(() => {
            const row = (name: string) => Locator.textOf(play.root.get(link(name)));

            assert.match(row("pi"), online);
            assert.equal(row("pi").split("1 day").length, 2);
            assert.equal(row("pi").includes("2 hr"), hiddenColumns.includes("uptime"));
            assert.equal(
              play.root.all(Locator.attr("title", /^1 day 2 hr/)).length,
              hiddenColumns.includes("uptime") ? 0 : 1,
            );
            assert.match(row("shed"), seen);
            assert.notContains(row("shed"), "1 day");
          }),
        {
          hiddenColumns,
          shown: {
            ...fleet,
            machines: [
              steadyPi,
              {
                ...steadyPi,
                id: laptopId,
                customName: "shed",
                connection: {
                  _tag: "Offline",
                  lastSeenAt: DateTime.makeUnsafe("2026-09-01T23:00:00Z"),
                },
              },
            ],
          },
        },
      ),
    ),
  );
}

test(
  "an offline machine keeps its cores, memory and last disk use, but not its CPU and memory use",
  testEffect(() => {
    const usage = {
      cpuUsedShare: 0.25,
      memoryUsedBytes: 2 * 1024 ** 3,
      disks: [
        { name: "Disk", holdsHome: true, totalBytes: 4e12, freeBytes: 1e11, purgeableBytes: 0 },
      ],
      sampledAt: DateTime.makeUnsafe("2026-09-01T23:00:00Z"),
    };

    const system = { ...raspberryPi, memoryBytes: 8 * 1024 ** 3 };
    const reporting = { ...pi, info: { ...pi.info, system }, usage };

    return withFleet(
      ({ play, dashboard, preferences }) =>
        Effect.gen(function* () {
          const row = () => Locator.textOf(play.root.get(link("pi")));

          assert.match(row(), /25%.*25%.*98%.*nearly full/s);

          yield* SubscriptionRef.set(
            dashboard.state,
            live({ ...fleet, machines: [{ ...reporting, connection: offline.connection }] }),
          );

          for (const compact of [false, true]) {
            yield* SubscriptionRef.update(preferences.state, (saved) => ({
              ...saved,
              fleet: { ...saved.fleet, compact },
            }));
            yield* TestHost.settle;
            assert.match(row(), /4 cores.*8 GB.*98%, 3.9 of 4 TB, when last online/s);
            assert.notContains(row(), "25%");
            assert.notContains(row(), "nearly full");
            assert.deepEqual(play.root.all(Locator.className("fleet-total")).map(Locator.textOf), [
              "0/1 online",
              "4 cores",
              "8 GB",
              "4 TB",
            ]);
            assert.notContains(Locator.textOf(play.root.get(panel)), "%");
            assert(play.root.query(Locator.attr("title", "When last online")));
          }
        }),
      { shown: { ...fleet, machines: [reporting] } },
    );
  }),
);

test(
  "a Raspberry Pi's row names its board, and a search for its processor still finds it",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.type(searchBox, "cortex");
          yield* play.expect(link("pi")).toExist();
          yield* play.expect(link("laptop")).toBeAbsent();
          yield* play.expect(Locator.text("Raspberry Pi 4 Model B")).toExist();
          yield* play.expect(Locator.text("Rev 1.5")).toBeAbsent();
          assert(!play.root.query(Locator.text("Cortex-A72")));
        }),
      { shown: { ...fleet, machines: [pi, { ...machine, id: laptopId, customName: "laptop" }] } },
    ),
  ),
);

test(
  "a row names the disk its figure is for, and any other disk that is nearly full, in both densities",
  testEffect(() =>
    withFleet(({ play, dashboard, preferences }) =>
      Effect.gen(function* () {
        const disk = { holdsHome: false, totalBytes: 4e12, purgeableBytes: 0 };

        yield* SubscriptionRef.set(dashboard.alerts, [
          testAlert(1, { machineId: machine.id, detail: "plums is 95% full, 90 GB free" }),
        ]);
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
          assert(
            play.root.query(HtmlLocator.role("link", { name: /plums is 95% full, 90 GB free/ })),
          );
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
          yield* play.click(button("Apply"));

          yield* play.expect(Locator.inside(link("nas"), speeds)).toExist();
          assert.match(Locator.textOf(play.root.get(link("nas"))), /CPU temperature 61°C/);

          for (const reading of ["Network", "CPU temperature"]) {
            yield* play
              .expect(Locator.inside(link("laptop"), Locator.text(`${reading} –not reported`)))
              .toExist();
          }
        }),
      {
        hiddenColumns: ["network", "temperature"],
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
        yield* play.click(button(/^Homelab\d/));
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
        yield* play.click(button(/^Homelab\d/));
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
        yield* play.click(button("Preview"));
        yield* play.expect(link("laptop")).toExist();
        yield* play.click(button("Back to options"));
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.click(button("Apply"));

        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(button(/^Homelab\d/)).toBeAbsent();
        assert(play.root.query(link("nas")));
      }),
    ),
  ),
);

test(
  "clearing a linked group with only one machine keeps focus when Filters disappears",
  testEffect(() =>
    withFleet(
      ({ play, router }) =>
        Effect.gen(function* () {
          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
          yield* play.click(button("Apply"));
          yield* router.navigate(AppRoute.Fleet.href({ search: { group: homelab.id } }));
          yield* play.click(button(/^Remove filter: Homelab/));
          yield* play.expect(button("Filters")).toBeAbsent();
          yield* play.expect(button("View options")).toBeFocused();
          assert.equal(router.location().url, AppRoute.Fleet.href());
        }),
      { shown: { ...grouped, machines: grouped.machines.slice(0, 1) } },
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
        yield* play.click(button("Apply"));
        yield* router.navigate(AppRoute.Fleet.href({ search: { group: homelab.id } }));

        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.expect(link("nas")).toExist();
        yield* play.expect(button(/^Homelab\d/)).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(HtmlLocator.role("heading", { name: /^Homelab/ })).toExist();

        yield* play.click(button(/^All/));
        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(button(/^Homelab\d/)).toBeAbsent();
        yield* play.expect(button("Filters")).toBeFocused();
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
        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));
        yield* play.click(button("Apply"));
        yield* play.click(button(/^Cloud\d/));
        yield* play.expect(cloudHeading).toExist();
        yield* play.expect(link("nas")).toBeAbsent();

        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));
        yield* play.click(button("Apply"));

        yield* play.expect(link("nas")).toExist();
        yield* play.expect(link("laptop")).toExist();
        yield* play.expect(cloudHeading).toBeAbsent();
        yield* play.expect(button(/^Cloud\d/)).toBeAbsent();
        assert.deepEqual(history.entries(), [AppRoute.Fleet.href({ search: { group: cloud.id } })]);

        yield* play.type(searchBox, "laptop");
        yield* play.expect(link("nas")).toBeAbsent();
        assert(play.root.query(button(/^Homelab\d/)));

        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));
        yield* play.click(button("Apply"));
        yield* play.expect(button(/^Cloud\d/)).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(link("laptop")).toBeAbsent();
      }),
    ),
  ),
);

test(
  "a search can still be cleared when only one machine remains",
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
        yield* play.expect(link("laptop")).toBeAbsent();
        yield* play.expect(button("Search machines")).toHaveAttribute("aria-expanded", "true");
        yield* play.click(button("Clear the search"));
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
          yield* play.click(button("Apply"));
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
  "a failed cost refresh keeps the previous figures and reports the error",
  testEffect(() =>
    withFleet(
      ({ play, sessions }) =>
        Effect.gen(function* () {
          const refreshError = Locator.text("Couldn’t refresh costs.");

          yield* play.expect(Locator.text("$20.00", { exact: true })).toExist();
          assert.equal(play.root.query(refreshError), undefined);

          yield* sessions.interruptOnly("Usage");
          yield* TestClock.adjust("5 minutes");
          yield* TestHost.settle;
          assert.equal(play.root.all(refreshError).length, 2);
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
        yield* play.click(button("Apply"));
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
          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("checkbox", { name: "Cost" }));
          assert.deepEqual(requests, []);
          yield* play.click(button("Preview"));
          yield* TestHost.settle;
          assert(requests.length > 0);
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
      ({ play, preferences: { saves } }) =>
        Effect.gen(function* () {
          yield* play.click(button("View options"));
          yield* play.expect(HtmlLocator.role("checkbox", { name: "Repos" })).toExist();
          assert.equal(play.root.query(HtmlLocator.role("checkbox", { name: "Cost" })), undefined);
          assert.equal(play.root.query(button("Sort by Cost")), undefined);
          assert.equal(play.root.query(HtmlLocator.role("option", { name: "Cost" })), undefined);
          yield* play.click(button("Hide all"));
          yield* play.click(button("Apply"));
          assert((yield* Queue.take(saves)).fleet?.hiddenColumns?.includes("cost"));
        }),
      {
        costs,
        hiddenColumns: ["cost"],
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

const sandboxesChip = button(/^Cloud sandboxes\d/);
const sandboxesHeading = HtmlLocator.role("heading", { name: /^Cloud sandboxes/ });
const onlySandboxes = AppRoute.Fleet({ search: { group: sandboxGroup.id } });

const headings = (root: { all: Effect.Success<ReturnType<typeof openFleet>>["root"]["all"] }) =>
  root.all(HtmlLocator.role("heading", { level: 2 })).map((heading) => {
    const text = Locator.textOf(heading);

    return ["Cloud sandboxes", "Homelab", "Other machines"].find((name) => text.startsWith(name));
  });

test(
  "sandboxes take the place an admin gave them among the groups, and come last without one",
  testEffect(() =>
    withFleet(
      ({ play, answerSandboxes }) =>
        Effect.gen(function* () {
          assert.deepEqual(headings(play.root), ["Homelab", "Other machines", "Cloud sandboxes"]);

          yield* answerSandboxes({ ...onlyBoat, before: homelab.id });
          assert.deepEqual(headings(play.root), ["Cloud sandboxes", "Homelab", "Other machines"]);

          yield* answerSandboxes({ ...onlyBoat, before: cloud.id });
          assert.deepEqual(headings(play.root), ["Homelab", "Other machines", "Cloud sandboxes"]);
        }),
      { sandboxes: onlyBoat },
    ),
  ),
);

const unread = { ...onlyBoat, connected: [{ ...boat, reading: null }] };

const isShown = (play: Effect.Success<ReturnType<typeof openFleet>>) => ({
  sandboxes: play.root.query(sandboxesHeading) !== undefined,
  greenhouse: play.root.query(Locator.text("greenhouse")) !== undefined,
  chip: play.root.query(sandboxesChip) !== undefined,
  nas: play.root.query(link("nas")) !== undefined,
  laptop: play.root.query(link("laptop")) !== undefined,
});

test(
  "the sandboxes' filter keeps the empty result until the provider disconnects",
  testEffect(() =>
    withFleet(
      ({ play, answerSandboxes }) =>
        Effect.gen(function* () {
          yield* play.click(sandboxesChip);
          assert.match(isShown(play), { greenhouse: true, nas: false, laptop: false });

          yield* answerSandboxes({
            ...onlyBoat,
            connected: [{ ...boat, reading: { ...boatReading, awake: [], ended: [compost] } }],
          });
          assert.match(isShown(play), { greenhouse: false, chip: true, nas: false });

          yield* answerSandboxes({
            ...onlyBoat,
            connected: [{ ...boat, reading: { ...boatReading, awake: [] } }],
          });
          const group = play.root.get(HtmlLocator.role("region", { name: /Cloud sandboxes/ }));
          assert.contains(
            Locator.textOf(group),
            "No Boat sandboxes are awake or have ended in the last 24 hours.",
          );
          yield* answerSandboxes({ connected: [], before: null });
          assert.match(isShown(play), { sandboxes: false, chip: false, nas: true, laptop: true });
        }),
      { sandboxes: onlyBoat },
    ),
  ),
);

test(
  "a search finds sandboxes by name, and a machine filter leaves them out",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* play.type(searchBox, "green");
          assert.match(isShown(play), { greenhouse: true, nas: false });

          yield* play.type(searchBox, "nas");
          assert.match(isShown(play), { sandboxes: false, nas: true });

          yield* play.type(searchBox, "");
          assert.match(isShown(play), { sandboxes: true, nas: true });

          yield* play.click(button(/^Filters/));
          yield* play.click(button("Connection"));
          yield* play.click(button(/^Online/));
          assert.match(isShown(play), { sandboxes: false, nas: true });

          yield* play.click(sandboxesChip);
          assert.match(isShown(play), { greenhouse: true, nas: false });
        }),
      { sandboxes: onlyBoat },
    ),
  ),
);

const hidesTheCostOfSandboxes = (shown: Fleet) =>
  withFleet(
    ({ play, preferences: { saves } }) =>
      Effect.gen(function* () {
        const group = HtmlLocator.role("region", { name: /Cloud sandboxes/ });
        assert.contains(Locator.textOf(play.root.get(group)), "Cost");

        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("checkbox", { name: "Cost" }));
        yield* play.click(button("Apply"));

        assert.deepEqual((yield* Queue.take(saves)).fleet?.hiddenColumns, [
          "network",
          "temperature",
          "cost",
        ]);
        assert.notContains(Locator.textOf(play.root.get(group)), "Cost");
      }),
    { shown, hiddenColumns: ["network", "temperature"], sandboxes: onlyBoat },
  );

test(
  "the cost of sandboxes can be hidden before any machine is paired",
  testEffect(() => hidesTheCostOfSandboxes({ ...grouped, machines: [] })),
);

test(
  "the cost of sandboxes can be hidden when no machine reports a cost",
  testEffect(() =>
    hidesTheCostOfSandboxes({
      ...grouped,
      machines: grouped.machines.map((paired) => ({ ...paired, features: noFeatures })),
    }),
  ),
);

test(
  "sandboxes can be searched beside a single machine",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          assert.match(isShown(play), { sandboxes: false, nas: true });

          yield* play.type(searchBox, "green");
          assert.match(isShown(play), { greenhouse: true, nas: false });
        }),
      {
        route: AppRoute.Fleet({ search: { q: "nas" } }),
        shown: { ...grouped, machines: grouped.machines.slice(0, 1) },
        sandboxes: onlyBoat,
      },
    ),
  ),
);

test(
  "machines wait for Boat's first reading, and a hub that restarts doesn't take the group away",
  testEffect(() =>
    withFleet(
      ({ play, answerSandboxes }) =>
        Effect.gen(function* () {
          assert.match(isShown(play), { sandboxes: false, nas: false });

          yield* answerSandboxes(onlyBoat);
          assert.match(isShown(play), { greenhouse: true, nas: true });

          yield* answerSandboxes(unread);
          yield* TestClock.adjust("5 seconds");
          yield* TestHost.settle;
          assert.match(isShown(play), { greenhouse: true, nas: true });
        }),
      { sandboxes: unread },
    ),
  ),
);

test(
  "a sandbox provider that stops answering is announced, even when it had no sandboxes",
  testEffect(() => {
    const none = { ...boat, reading: { ...boatReading, awake: [], notAwake: [], ended: [] } };

    return withFleet(
      ({ play, answerSandboxes }) =>
        Effect.gen(function* () {
          const reading = "Reading Boat…";
          const empty = "No Boat sandboxes are awake or have ended in the last 24 hours.";
          const failed = "The hub can't read Boat.";

          const announced = () =>
            play.root
              .all(HtmlLocator.role("status"))
              .map((region) => Locator.textOf(region))
              .filter((text) => [reading, empty, failed].includes(text));

          yield* TestClock.adjust("3 seconds");
          yield* TestHost.settle;
          assert.deepEqual(announced(), [reading]);
          yield* answerSandboxes({ connected: [none], before: null });
          assert.deepEqual(announced(), [empty]);
          yield* answerSandboxes({ connected: [{ ...none, failure: "Offline." }], before: null });
          assert.deepEqual(announced(), [failed]);
          yield* answerSandboxes({ connected: [none], before: null });
          assert.deepEqual(announced(), [empty]);
        }),
      { sandboxes: unread },
    );
  }),
);

test(
  "Boat's sandboxes don't wait for exe.dev, and both survive a hub that restarts",
  testEffect(() =>
    withFleet(
      ({ play, answerSandboxes }) =>
        Effect.gen(function* () {
          const hasVm = () => play.root.query(Locator.text("trellis")) !== undefined;
          assert.match(isShown(play), { greenhouse: true, nas: true });
          assert.equal(hasVm(), false);

          const notices = () =>
            play.root.all(HtmlLocator.role("status")).map((region) => Locator.textOf(region));

          assert.contains(notices(), "Reading exe.dev…");
          yield* answerSandboxes({
            connected: [
              boat,
              { ...exeDev, reading: { ...boatReading, awake: [], thisMonth: null } },
            ],
            before: null,
          });
          assert.contains(notices(), "exe.dev returned no VMs.");
          yield* answerSandboxes({ connected: [boat, exeDev], before: null });
          assert.equal(hasVm(), true);
          assert.notContains(notices(), "exe.dev returned no VMs.");

          yield* answerSandboxes({
            connected: [boat, { ...exeDev, reading: null }],
            before: null,
          });
          assert.equal(hasVm(), true);

          yield* answerSandboxes(onlyBoat);
          assert.equal(hasVm(), false);
        }),
      {
        sandboxes: { connected: [boat, { ...exeDev, reading: null }], before: null },
        hiddenColumns: ["status"],
      },
    ),
  ),
);

test(
  "machines show without Boat when it takes long to answer",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("3 seconds");
          yield* TestHost.settle;
          assert.match(isShown(play), { sandboxes: false, nas: true });
        }),
      { sandboxes: unread },
    ),
  ),
);

test(
  "sandboxes that can't be read keep their group, their filter and their place in the dialog",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          assert.match(isShown(play), { sandboxes: true, chip: true });
          assert(play.root.query(link("Check the connection to Boat")));

          yield* play.click(button(/^Filters/));
          yield* play.click(button("Connection"));
          yield* play.click(button(/^Online/));
          yield* play.click(sandboxesChip);
          assert(play.root.query(link("Check the connection to Boat")));

          yield* play.click(button("View options"));
          yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
          yield* TestHost.settle;
          assert(play.root.query(button("Move Cloud sandboxes")));
          assert.greaterThan(play.root.all(Locator.text("sandbox")).length, 0);
        }),
      {
        sandboxes: {
          connected: [{ ...boat, reading: null, failure: "This Boat key has expired." }],
          before: null,
        },
      },
    ),
  ),
);

for (const [who, options] of [
  ["someone who isn't an admin", { sandboxes: notAdmin }],
  ["a dashboard without sign-in", { owner: null }],
  ["an admin without a provider", {}],
] as const) {
  test(
    `${who} gets every machine from a link to the sandboxes, and nothing names them`,
    testEffect(() =>
      withFleet(
        ({ play }) =>
          Effect.gen(function* () {
            assert.match(isShown(play), { sandboxes: false, chip: false, nas: true, laptop: true });

            yield* play.click(button("View options"));
            yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
            yield* TestHost.settle;
            assert(play.root.query(button("Edit Homelab")));
            assert.equal(play.root.query(button("Move Cloud sandboxes")), undefined);
            assert.equal(play.root.all(Locator.text("sandbox")).length, 0);
          }),
        { ...options, route: onlySandboxes },
      ),
    ),
  );
}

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
      usage: {
        ...stored(0.9),
        ...measured(61, 2_400_000),
        networkLink: { type: "ethernet", bitsPerSecond: 2_500_000_000 },
      },
    };

    const idle = {
      ...machine,
      id: laptopId,
      customName: "idle",
      usage: { ...stored(0.1), cpuCelsius: 44 },
    };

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
          assert.match(shown, /Ethernet, 2\.5 Gb\/s, 2\.4 MB\/s received, 48 KB\/s sent9\.6 MB\/s/);
          assert.equal(play.root.all(Locator.attr("title", "Ethernet, 2.5 Gb/s")).length, 1);
          assert.match(shown, /61°C72°C/);

          const unspoken = play.root
            .all(Locator.attr("aria-hidden", "true"))
            .map((node) => Locator.textOf(node));

          assert.contains(unspoken, "9.6 MB/s48 KB/s");
          assert.contains(unspoken, "72°C");
          assert.notContains(Locator.textOf(play.root.get(link("idle"))), "44°C");
        }),
      { shown: { ...fleet, machines: [started, idle, busy] } },
    );
  }),
);

test(
  "Needs attention shows each machine's alerts with where to fix them, even with Disk hidden",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.gen(function* () {
          const settings = "/fleet/bbbbbbbb-0000-4000-8000-000000000000?tab=settings";

          yield* play
            .expect(link("Disk is 90% full, 10 GB free on Oak"))
            .toHaveAttribute("href", "/repos/clean-up");
          yield* play
            .expect(link("Agent update failed on Cedar"))
            .toHaveAttribute("href", settings);
          yield* play.expect(Locator.text("Cedar is offline")).toBeAbsent();
          assert.equal(play.root.query(link("Quiet")), undefined);
        }),
      {
        hiddenColumns: ["disk"],
        shown: {
          ...fleet,
          machines: [
            { ...machine, id: laptopId, customName: "Oak" },
            { ...offline, customName: "Cedar" },
            { ...machine, customName: "Quiet" },
          ],
        },
        alerts: [
          testAlert(1, {
            machineId: laptopId,
            title: "Disk nearly full on Oak",
            detail: "Disk is 90% full, 10 GB free",
            path: "/repos/clean-up",
          }),
          testAlert(2, {
            machineId: offline.id,
            condition: "agent-update-failed",
            title: "Agent update failed on Cedar",
            path: "/fleet/bbbbbbbb-0000-4000-8000-000000000000?tab=settings",
          }),
          testAlert(3, {
            machineId: offline.id,
            condition: "server-offline",
            title: "Cedar is offline",
          }),
        ],
        route: AppRoute.Fleet({ search: { filters: ["attention"] } }),
      },
    ),
  ),
);

test(
  "a repository can have a Git status without a machine alert or any changes to sync",
  testEffect(() =>
    withFleet(
      ({ play }) =>
        Effect.sync(() => {
          assert(
            play.root.query(
              Locator.text(
                "with conflicts, Git operations, missing branches, unavailable folders or unreadable checkouts",
              ),
            ),
          );
          assert.equal(play.root.query(Locator.text("✓ Clean")), undefined);
        }),
      {
        shown: {
          ...fleet,
          machines: [
            {
              ...machine,
              repositoryTotals: {
                total: 1,
                cloned: 1,
                problems: 1,
                uncommitted: 0,
                toPush: 0,
                toPull: 0,
              },
            },
          ],
        },
      },
    ),
  ),
);
