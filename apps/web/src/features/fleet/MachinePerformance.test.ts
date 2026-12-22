import { DateTime, Effect, Exit, Layer, Queue, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachinePerformance } from "./MachinePerformance.ts";
import { controlledHub, machine } from "./testFleet.ts";

const minute = (offset: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 1, 10, offset));

const measured = (offset: number) => ({
  ...machine,
  usage: {
    cpuUsedShare: 0.42,
    memoryUsedBytes: null,
    disk: null,
    loadAverage: [1, 2, 3] as const,
    sampledAt: minute(offset),
  },
});

const MachineRoute = AppRoute.subset(["Machine"]);
const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: MachineRoute } });

const Performance = Html.component({
  name: "Performance",
  props: Schema.Struct({ route: MachineRoute }),
  model: MachineRoute,
  message: Message,
}).make({
  init: ($) => $.set($.props.route),
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(MachineRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) => MachinePerformance(h, { props: { route, machine: measured(0) } }),
});

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const pressed = (name: RegExp) => Locator.and(button(name), Locator.attr("aria-pressed", "true"));

test(
  "the chart follows the chosen range, retries a failed read, refreshes every minute and stays when that fails",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      const reply = Effect.fnUntraced(function* (cpu: number | null) {
        const request = yield* Queue.take(sent);

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit:
            cpu === null
              ? Exit.die("no answer")
              : Exit.succeed({
                  until: minute(0),
                  readings: [{ at: minute(0), cpu, memory: null, disk: null }],
                }),
        });
        yield* TestHost.settle;

        return request.payload;
      });

      const params = { machineId: machine.id };
      const route = AppRoute.Machine({ params, search: { metric: "memory" } });
      const history = Router.memoryHistory(AppRoute.print(route));

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Performance, { route });

        yield* play.expect(pressed(/^Memory/)).toExist();
        yield* play.click(button(/^Disk/));
        yield* play.expect(pressed(/^Disk/)).toExist();
        assert.deepEqual(history.entries(), [
          AppRoute.Machine.href({ params, search: { metric: "disk" } }),
        ]);
        yield* play.click(button(/^CPU/));

        assert.deepEqual(yield* reply(null), { machineId: machine.id, range: "hour" });
        yield* play.expect(Locator.text("Unable to load the history.")).toExist();

        yield* play.click(button("Try again"));
        yield* reply(0.31);
        yield* play.expect(Locator.text("Peak 31%")).toExist();

        yield* play.click(button(/Last 7 days/i));
        assert.deepEqual(yield* reply(0.77), { machineId: machine.id, range: "week" });
        yield* play.expect(Locator.text("Peak hourly average 77%")).toExist();
        assert.deepEqual(history.entries(), [
          AppRoute.Machine.href({ params, search: { range: "week" } }),
        ]);

        yield* play.click(button(/Last hour/i));
        yield* reply(0.31);
        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        yield* reply(0.58);
        yield* play.expect(Locator.text("Peak 58%")).toExist();

        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        yield* reply(null);
        yield* play.expect(Locator.text("Couldn’t refresh the chart.")).toExist();
        yield* play.expect(Locator.text("Peak 58%")).toExist();
      }).pipe(
        Effect.provide(
          yield* Layer.build(Layer.merge(hub, Router.memory({ ...routing, history }))),
        ),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
