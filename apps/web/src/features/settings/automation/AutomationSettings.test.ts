import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live } from "../../fleet/testFleet.ts";
import { AutomationSettings } from "./AutomationSettings.ts";

const updateAgents = HtmlLocator.role("switch", { name: "Update agents" });

test(
  "agent updates are off at first, and a switch the hub couldn't save goes back",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(AutomationSettings, {
        route: AppRoute.AutomationSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const isOn = () => play.root.get(updateAgents).attrs?.["aria-checked"];

      const reply = Effect.fnUntraced(function* (exit: Exit.Exit<void, StorageUnavailable>) {
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { patch: { updateAgents: true } });
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
        yield* TestHost.settle;
      });

      assert.equal(isOn(), "false");

      yield* play.click(updateAgents);
      assert.equal(isOn(), "true");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(isOn(), "false");

      yield* play.click(updateAgents);
      yield* reply(Exit.void);
      yield* SubscriptionRef.set(state, live({ ...fleet, automation: { updateAgents: true } }));
      yield* TestHost.settle;
      assert.equal(isOn(), "true");
      assert(play.root.query(Locator.text("Saved")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sends one choice at a time, so an earlier one can't hide that the last wasn't saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(AutomationSettings, {
        route: AppRoute.AutomationSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const reply = Effect.fnUntraced(function* (
        chosen: boolean,
        exit: Exit.Exit<void, StorageUnavailable>,
      ) {
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { patch: { updateAgents: chosen } });
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
        yield* TestHost.settle;
      });

      yield* play.click(updateAgents);
      yield* play.click(updateAgents);
      assert.equal(yield* Queue.size(sent), 1);
      yield* reply(true, Exit.void);
      assert.equal(play.root.query(Locator.text("Saved")), undefined);
      yield* reply(false, Exit.fail(new StorageUnavailable()));
      assert.equal(play.root.query(Locator.text("Saved")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "both choices reach the hub after somebody leaves the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      const connected = yield* Layer.build(hub);

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AutomationSettings, {
          route: AppRoute.AutomationSettings(),
        });

        yield* play.click(updateAgents);
        yield* play.click(updateAgents);
      }).pipe(Effect.provide(connected), Effect.scoped);

      const first = yield* Queue.take(sent);
      assert.deepEqual(first.payload, { patch: { updateAgents: true } });
      yield* write({ _tag: "Exit", clientId: 0, requestId: first.id, exit: Exit.void });
      yield* TestHost.settle;
      assert.equal(yield* Queue.size(sent), 1);
      assert.deepEqual((yield* Queue.take(sent)).payload, { patch: { updateAgents: false } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
