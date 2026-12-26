import { Effect, Exit } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, takeRequest } from "../../fleet/testFleet.ts";
import { RunnerPriceSettings } from "./RunnerPriceSettings.ts";

import type { RunnerPrices } from "@fleetfrog/protocol/domain/runnerPrices";

const button = (name: string) => HtmlLocator.role("button", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });

test(
  "admins can replace a built-in rate, restore it and add and remove a custom label",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      const play = yield* HtmlPlay.make(RunnerPriceSettings, {}).pipe(Effect.provide(hub));
      const watch = yield* takeRequest(sent, "WatchRunnerPrices");

      const publish = (prices: RunnerPrices) =>
        write({ _tag: "Chunk", clientId: 0, requestId: watch.id, values: [prices] });

      const finish = Effect.fnUntraced(function* (prices: RunnerPrices) {
        const request = yield* takeRequest(sent, "UpdateRunnerPrice");
        yield* publish(prices);
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
        yield* TestHost.settle;

        return request.payload;
      });

      yield* publish([]);
      yield* TestHost.settle;
      yield* play.click(button("Edit price for Linux x64"));
      const amount = field("US dollars per minute");
      yield* play.expect(amount).toBeFocused();
      yield* play.type(amount, "0.008");
      yield* play.submit(Locator.tag("form"));
      const linux = { runner: { _tag: "BuiltIn", name: "Linux x64" }, price: 0.008 } as const;
      assert.deepEqual(yield* finish([linux]), { change: linux });
      yield* play.expect(button("Edit price for Linux x64")).toBeFocused();
      yield* play.click(button("Restore default for Linux x64"));
      assert.deepEqual(yield* finish([]), { change: { runner: linux.runner, price: null } });
      yield* play.expect(button("Edit price for Linux x64")).toBeFocused();
      yield* play.type(field("Runner label"), "orchard-large");
      yield* play.type(amount, "-2");
      yield* play.submit(Locator.tag("form"));
      yield* play.expect(Locator.text("Enter a price from 0 to 1,000,000.")).toExist();
      yield* play.type(amount, "0.00000000001");
      yield* play.submit(Locator.tag("form"));
      const custom = { runner: { _tag: "Label", name: "orchard-large" }, price: 1e-11 } as const;
      assert.deepEqual(yield* finish([custom]), { change: custom });
      yield* play.click(button("Edit price for orchard-large"));
      yield* play.submit(Locator.tag("form"));
      assert.deepEqual(yield* finish([custom]), { change: custom });
      yield* play.click(button("Remove for orchard-large"));
      assert.deepEqual(yield* finish([]), { change: { runner: custom.runner, price: null } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
