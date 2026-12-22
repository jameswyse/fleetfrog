import { DateTime, Effect, Exit, Queue } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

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

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

test(
  "the chart follows the chosen range, retries a failed read and refreshes every minute",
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

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePerformance, { machine: measured(0) });

        assert.deepEqual(yield* reply(null), { machineId: machine.id, range: "hour" });
        yield* play.expect(Locator.text("Unable to load the history.")).toExist();

        yield* play.click(button("Try again"));
        yield* reply(0.31);
        yield* play.expect(Locator.text("Peak 31%")).toExist();

        yield* play.click(button(/Last 7 days/i));
        assert.deepEqual(yield* reply(0.77), { machineId: machine.id, range: "week" });
        yield* play.expect(Locator.text("Peak hourly average 77%")).toExist();

        yield* play.click(button(/Last hour/i));
        yield* reply(0.31);
        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        yield* reply(0.58);
        yield* play.expect(Locator.text("Peak 58%")).toExist();
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
