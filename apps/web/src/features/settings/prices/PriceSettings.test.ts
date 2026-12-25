import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { Reactivity } from "effect/reactivity";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live } from "../../fleet/testFleet.ts";
import { ReadUsage } from "../../usage/readUsage.ts";
import { PriceSettingsView } from "./PriceSettings.ts";

const counts = {
  sessions: 1,
  input: 1000,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: null,
  cost: null,
  cacheSaving: null,
  unpriced: 1000,
};

const usage = ReadUsage.toLayer(({ owner: _, by, ...scope }) =>
  Effect.succeed({
    from: "2026-03-01",
    to: "2026-04-01",
    by,
    scope,
    total: counts,
    agents: [],
    groups: [
      { ...counts, id: "acme/large-20260101" },
      { ...counts, id: "acme/large" },
      { ...counts, id: "claude-opus-4-8" },
      { ...counts, id: null },
    ],
    series: [],
    topSessions: { cost: [], tokens: [] },
    uncounted: 0,
    claudeUsageMayBeIncompleteBefore: null,
  }),
);

const openSettings = Effect.gen(function* () {
  const { hub, state, sent, write } = yield* controlledHub;
  const context = yield* Layer.build(Layer.mergeAll(hub, usage, Reactivity.layer));

  const play = yield* HtmlPlay.make(PriceSettingsView, { owner: "tester" }).pipe(
    Effect.provide(context),
  );

  const saveWith = Effect.fnUntraced(function* (prices: typeof fleet.prices) {
    const request = yield* Queue.take(sent);
    yield* SubscriptionRef.set(state, live({ ...fleet, prices }));
    yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
    yield* TestHost.settle;

    return request.payload;
  });

  return { play, saveWith };
});

const list = new Intl.ListFormat(undefined, { type: "conjunction" });
const button = (name: string) => HtmlLocator.role("button", { name });
const amount = (name: string) => HtmlLocator.role("spinbutton", { name });

test(
  "a model without a price can be given one, under its undated name, and changed or removed later",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saveWith } = yield* openSettings;

      yield* play
        .expect(Locator.text("2K tokens in the last 90 days aren’t in your costs."))
        .toExist();
      yield* play.expect(button("Set price of claude-opus-4-8")).toBeAbsent();

      yield* play.click(button("Set price of acme/large"));
      yield* play.expect(amount("Input")).toBeFocused();
      yield* play.type(amount("Input"), "1.5");
      yield* play.type(amount("Output"), "6");
      yield* play.submit(Locator.tag("form"));

      const price = { input: 1.5, output: 6, cacheRead: null, cacheWrite: null };
      assert.deepEqual(yield* saveWith([{ model: "acme/large", ...price }]), {
        change: { model: "acme/large", price },
      });

      yield* play.expect(Locator.text("$1.50 for input and $6.00 for output")).toExist();
      yield* play.click(button("Edit price of acme/large"));
      yield* play.type(amount("Cache read"), "0.25");
      yield* play.submit(Locator.tag("form"));
      yield* play.type(HtmlLocator.role("textbox", { name: "Model" }), "acme/small");

      const edited = { ...price, cacheRead: 0.25 };
      assert.deepEqual(yield* saveWith([{ model: "acme/large", ...edited }]), {
        change: { model: "acme/large", price: edited },
      });
      yield* play.expect(HtmlLocator.role("textbox", { name: "Model" })).toHaveValue("acme/small");

      yield* play
        .expect(
          Locator.text(
            list.format(["$1.50 for input", "$6.00 for output", "$0.25 for cache reads"]),
          ),
        )
        .toExist();
      yield* play.click(button("Remove price of acme/large"));
      assert.deepEqual(yield* saveWith([]), { change: { model: "acme/large", price: null } });
      yield* play.expect(button("Edit price of acme/large")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a price needs a model FleetFrog has no price for, and amounts in range",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSettings;

      yield* play.type(HtmlLocator.role("textbox", { name: "Model" }), "claude-opus-4-8-20260101");
      yield* play.type(amount("Input"), "-1");
      yield* play.submit(Locator.tag("form"));

      yield* play
        .expect(Locator.text("FleetFrog already has a price for claude-opus-4-8."))
        .toExist();
      assert.equal(play.root.all(Locator.text("Enter a price from 0 to 1,000,000.")).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
