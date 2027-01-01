import { DateTime, Effect, Exit, Layer, Queue, Schema, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachinePerformance } from "./MachinePerformance.ts";
import { controlledHub, machine, takeRequest, testPreferences } from "./testFleet.ts";

import type { LiveReadings } from "@fleetfrog/protocol/domain/liveReadings";
import type { MachineReadings } from "@fleetfrog/protocol/domain/machineReading";

const minute = (offset: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 1, 10, offset));

const measured = (offset: number) => ({
  ...machine,
  usage: {
    cpuUsedShare: 0.42,
    memoryUsedBytes: null,
    disks: [],
    loadAverage: [1, 2, 3] as const,
    sampledAt: minute(offset),
  },
});

const reportsEverything = {
  ...measured(0),
  usage: {
    ...measured(0).usage,
    networkSpeed: { receivedBytesPerSecond: 2_400_000, sentBytesPerSecond: 48_000 },
    cpuCelsius: 51.6,
    gpuUsedShare: 0.32,
  },
};

const MachineRoute = AppRoute.subset(["Machine"]);
const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: MachineRoute } });

const Performance = Html.component({
  name: "Performance",
  props: Schema.Struct({ route: MachineRoute, machine: Machine }),
  model: MachineRoute,
  message: Message,
}).make({
  init: ($) => $.set($.props.route),
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(MachineRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) => MachinePerformance(h, { props: { route, machine: h.props.machine } }),
});

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const pressed = (name: RegExp) => Locator.and(button(name), Locator.attr("aria-pressed", "true"));

test(
  "the chart follows the chosen range, retries a failed read, refreshes every minute and stays when that fails",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      const reply = Effect.fnUntraced(function* (memory: number | null) {
        const request = yield* takeRequest(sent, "ReadMachineReadings");

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit:
            memory === null
              ? Exit.die("no answer")
              : Exit.succeed({
                  until: minute(0),
                  readings: [
                    {
                      at: minute(0),
                      cpu: null,
                      memory,
                      gpu: null,
                      network: null,
                      cpuCelsius: null,
                    },
                  ],
                }),
        });
        yield* TestHost.settle;

        return request.payload;
      });

      const params = { machineId: machine.id };
      const route = AppRoute.Machine({ params, search: { metric: "memory" } });
      const history = Router.memoryHistory(AppRoute.print(route));

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Performance, { route, machine: measured(0) });

        yield* play.expect(pressed(/^Memory/)).toExist();
        yield* play.click(button(/^CPU/));
        yield* play.expect(pressed(/^CPU/)).toExist();
        assert.deepEqual(history.entries(), [
          AppRoute.Machine.href({ params, search: { metric: "cpu" } }),
        ]);
        yield* play.click(button(/^Memory/));

        assert.deepEqual(yield* reply(null), { machineId: machine.id, range: "hour" });
        yield* play.expect(Locator.text("Unable to load the history.")).toExist();

        yield* play.click(button("Try again"));
        yield* reply(0.31);
        yield* play.expect(Locator.text("Peak minute 31%")).toExist();

        yield* play.click(button(/Last 7 days/i));
        assert.deepEqual(yield* reply(0.77), { machineId: machine.id, range: "week" });
        yield* play.expect(Locator.text("Peak hourly average 77%")).toExist();
        assert.deepEqual(history.entries(), [
          AppRoute.Machine.href({ params, search: { metric: "memory", range: "week" } }),
        ]);

        yield* play.click(button(/Last hour/i));
        yield* reply(0.31);
        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        yield* reply(0.58);
        yield* play.expect(Locator.text("Peak minute 58%")).toExist();

        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        yield* reply(null);
        yield* play.expect(Locator.text("Couldn’t refresh the chart.")).toExist();
        yield* play.expect(Locator.text("Peak minute 58%")).toExist();
      }).pipe(
        Effect.provide(
          yield* Layer.build(Layer.merge(hub, Router.memory({ ...routing, history }))),
        ),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const openPanel = Effect.fnUntraced(function* (
  shown: Machine,
  search: (typeof MachineRoute.Type)["search"],
  readings: MachineReadings["readings"],
) {
  const { sent, write, hub, interrupts, state } = yield* controlledHub;
  const route = AppRoute.Machine({ params: { machineId: machine.id }, search });
  const history = Router.memoryHistory(AppRoute.print(route));

  const preferences = yield* testPreferences;

  const services = yield* Layer.build(
    Layer.mergeAll(hub, preferences.layer, Router.memory({ ...routing, history })),
  );

  return yield* Effect.gen(function* () {
    const play = yield* HtmlPlay.make(Performance, { route, machine: shown });
    const requests = yield* Queue.takeN(sent, 2);
    const past = requests.find(({ tag }) => tag === "ReadMachineReadings");
    const live = requests.find(({ tag }) => tag === "WatchLiveReadings");

    assert(past && live);
    yield* write({
      _tag: "Exit",
      clientId: 0,
      requestId: past.id,
      exit: Exit.succeed({ until: minute(0), readings }),
    });
    yield* TestHost.settle;

    const report = (...changed: LiveReadings["changed"]) =>
      write({
        _tag: "Chunk",
        clientId: 0,
        requestId: live.id,
        values: [{ at: minute(0), changed }],
      }).pipe(Effect.andThen(TestHost.settle));

    return { play, live, report, interrupts, state, preferences: preferences.state };
  }).pipe(Effect.provide(services));
});

test(
  "GPU, network speed and temperature show only on a machine that reports them",
  testEffect(() =>
    Effect.gen(function* () {
      const rows = HtmlLocator.role("button", { name: /^(?:CPU|Memory|GPU|Network)/ });
      const { play: full } = yield* openPanel(reportsEverything, {}, []);

      assert.deepEqual(full.root.all(rows).map(Locator.textOf), [
        "CPU 42%42%",
        "Memory No reading–",
        "GPU 32%32%",
        "Network 2.4 MB/s received, 48 KB/s sent2.4 MB/s48 KB/s",
        "CPU temperature 52°C52°C",
      ]);

      const { play: older } = yield* openPanel(measured(0), { metric: "temperature" }, []);

      assert.deepEqual(older.root.all(rows).map(Locator.textOf), [
        "CPU 42%42%",
        "Memory No reading–",
      ]);
      assert(!Locator.textOf(older.root.get(HtmlLocator.role("region"))).includes("GPU"));
      yield* older.expect(pressed(/^CPU/)).toExist();

      const { play: offline } = yield* openPanel(
        {
          ...reportsEverything,
          connection: { _tag: "Offline", lastSeenAt: minute(0) },
        },
        {},
        [],
      );

      yield* offline.expect(button("GPU No reading")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a saved GPU choice falls back to CPU on a 1.0 agent or any machine without GPU readings",
  testEffect(() =>
    Effect.gen(function* () {
      for (const agentVersion of ["1.0.0", "1.5.0"]) {
        const { play } = yield* openPanel(
          { ...measured(0), info: { ...machine.info, agentVersion } },
          { metric: "gpu" },
          [{ at: minute(-1), cpu: 0.5, memory: 0.25, gpu: null, network: null, cpuCelsius: null }],
        );

        assert.equal(play.root.query(button(/^GPU/)), undefined);
        yield* play.expect(pressed(/^CPU/)).toExist();
        yield* play.expect(Locator.text("Peak minute 50%")).toExist();
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "GPU history stays available between reports and live updates keep a stable spoken label",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, report } = yield* openPanel(measured(0), { metric: "gpu" }, [
        { at: minute(-1), cpu: null, memory: null, gpu: 0.5, network: null, cpuCelsius: null },
      ]);

      yield* play.expect(pressed(/^GPU No reading/)).toExist();
      yield* play.expect(Locator.text("Peak minute 50%")).toExist();
      yield* report({
        machineId: machine.id,
        usage: { ...measured(0).usage, gpuUsedShare: 0 },
        stopped: false,
      });
      yield* play.expect(pressed(/^GPU No saved reading/)).toExist();
      yield* report({
        machineId: machine.id,
        usage: { ...measured(0).usage, gpuUsedShare: 0.75 },
        stopped: false,
      });
      yield* play.expect(pressed(/^GPU No saved reading/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the GPU button charts stored readings, including zero, and skips missing samples",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPanel(
        reportsEverything,
        {},
        [0, 0.25, null, null, 0.5, 0.75].map((gpu, index) => ({
          at: minute(index - 6),
          cpu: null,
          memory: null,
          gpu,
          network: null,
          cpuCelsius: null,
        })),
      );

      yield* play.click(button("GPU 32%"));
      yield* play.expect(pressed(/^GPU/)).toExist();
      yield* play.expect(Locator.text("Peak minute 75%")).toExist();
      const chart = HtmlLocator.role("img", { name: /lowest 0%.*latest 75%/ });
      yield* play.expect(chart).toExist();

      const line = play.root.get(
        Locator.attr("stroke-linecap", "round").pipe(Locator.inside(chart)),
      );

      assert.equal(String(line.attrs?.d).match(/M/g)?.length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change of units updates live and historical temperatures including spoken readings",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences, report } = yield* openPanel(
        reportsEverything,
        { metric: "temperature" },
        [{ at: minute(-1), cpu: null, memory: null, gpu: null, network: null, cpuCelsius: 50 }],
      );

      yield* report({
        machineId: machine.id,
        usage: { ...reportsEverything.usage, gpuUsedShare: 0, cpuCelsius: 60 },
        stopped: false,
      });
      const temperature = () => play.root.get(pressed(/^CPU temperature/));
      assert.contains(Locator.textOf(temperature()), "52°C60°C");
      yield* SubscriptionRef.update(preferences, (value) => ({ ...value, fahrenheit: true }));
      yield* TestHost.settle;
      assert.contains(Locator.textOf(temperature()), "125°F140°F");
      assert.equal(HtmlLocator.nameOf(play.root.container, temperature()), "CPU temperature 125°F");
      const text = Locator.textOf(play.root.get(HtmlLocator.role("region")));
      assert.contains(text, "GPU 32%0%");
      assert.contains(text, "122°F");
      assert(!text.includes("°C"));
      yield* play.expect(HtmlLocator.role("img", { name: /lowest 122°F.*latest 122°F/ })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the network chart gives the peak of each direction on one scale",
  testEffect(() =>
    Effect.gen(function* () {
      const reading = (offset: number, received: number, sent: number) => ({
        at: minute(offset),
        cpu: null,
        memory: null,
        gpu: null,
        network: { receivedBytesPerSecond: received, sentBytesPerSecond: sent },
        cpuCelsius: null,
      });

      const { play } = yield* openPanel(reportsEverything, { metric: "network" }, [
        reading(-2, 7_300_000, 20_000),
        reading(-1, 1_000_000, 310_000),
      ]);

      const text = Locator.textOf(play.root.get(HtmlLocator.role("region")));

      assert.contains(text, "Peak minuteReceived7.3 MB/sSent310 KB/s");
      assert.contains(text, "8 MB/s4 MB/s0 MB/s");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "figures move as readings arrive while a screen reader keeps the minute's, and say when they stop",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, live, report, interrupts } = yield* openPanel(measured(0), {}, []);
      const cpu = () => Locator.textOf(play.root.get(button(/^CPU/)));
      const spoken = () => HtmlLocator.nameOf(play.root.container, play.root.get(button(/^CPU/)));
      const { usage } = measured(0);

      const reading = {
        machineId: machine.id,
        usage: { ...usage, cpuUsedShare: 0.87 },
        stopped: false,
      };

      yield* report(reading);
      assert.equal(cpu(), "CPU 42%87%");
      assert.equal(spoken(), "CPU 42%");

      yield* report({ ...reading, stopped: true });
      assert.equal(cpu(), "CPUNot updating 42%, not updating87%");

      yield* TestHost.setVisible(false);
      yield* TestHost.settle;
      assert.equal(yield* Queue.take(interrupts), live.id);
      assert.equal(cpu(), "CPU 42%42%");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a burst on the network keeps the chart's scale after it passes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, report } = yield* openPanel(reportsEverything, { metric: "network" }, [
        {
          at: minute(-1),
          cpu: null,
          memory: null,
          gpu: null,
          network: { receivedBytesPerSecond: 1_000_000, sentBytesPerSecond: 20_000 },
          cpuCelsius: null,
        },
      ]);

      const receiving = (receivedBytesPerSecond: number) =>
        report({
          machineId: machine.id,
          usage: {
            ...reportsEverything.usage,
            networkSpeed: { receivedBytesPerSecond, sentBytesPerSecond: 0 },
          },
          stopped: false,
        });

      const chart = () => Locator.textOf(play.root.get(HtmlLocator.role("region")));

      yield* receiving(55_000_000);
      assert.contains(chart(), "60 MB/s30 MB/s0 MB/s");
      yield* receiving(1_000_000);
      assert.contains(chart(), "60 MB/s30 MB/s0 MB/s");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "losing the hub puts back the last minute's figures instead of leaving old ones looking live",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, report, state } = yield* openPanel(measured(0), {}, []);
      const cpu = () => Locator.textOf(play.root.get(button(/^CPU/)));

      yield* report({
        machineId: machine.id,
        usage: { ...measured(0).usage, cpuUsedShare: 0.87 },
        stopped: false,
      });
      assert.equal(cpu(), "CPU 42%87%");

      yield* SubscriptionRef.update(state, (hub) => ({ ...hub, status: "Restarting" as const }));
      yield* TestHost.settle;
      assert.equal(cpu(), "CPU 42%42%");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an old connection's live reading cannot override a new full report",
  testEffect(() =>
    Effect.gen(function* () {
      assert(machine.connection._tag === "Online");

      const reconnected = {
        ...measured(1),
        connection: { ...machine.connection, since: minute(1) },
      };

      const { play, report } = yield* openPanel(reconnected, {}, []);

      yield* report({
        machineId: machine.id,
        usage: { ...measured(0).usage, cpuUsedShare: 0.87 },
        stopped: false,
      });
      assert.equal(Locator.textOf(play.root.get(button(/^CPU/))), "CPU 42%42%");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
