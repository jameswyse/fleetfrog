import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  controlledHub,
  fleet,
  live,
  machine,
  unconfirmed,
  unconfirmedHub,
} from "../../fleet/testFleet.ts";
import { testSessionHub } from "../../sessions/testSessions.ts";
import { Collection } from "./Collection.ts";
import { CollectionSwitch } from "./CollectionSwitch.ts";

import type { RpcMessage } from "effect/rpc";

const label = "Collect Codex sessions on studio";
const box = HtmlLocator.role("checkbox", { name: label });

const collecting = (enabled: boolean) =>
  live({
    ...fleet,
    machines: [
      {
        ...machine,
        sessionCollection: [
          { tool: "codex", enabled },
          { tool: "claude-code", enabled: true },
        ],
      },
    ],
  });

test(
  "a change that may not have reached the hub shows the saved setting and says so",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(CollectionSwitch, {
        machineId: machine.id,
        tool: "codex",
        label,
        enabled: true,
        count: null,
      });

      yield* play.change(box, { checked: false });
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(HtmlLocator.checked(play.root.get(box)), true);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "a switch changed twice says it saved only once the hub has the second choice",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(CollectionSwitch, {
        machineId: machine.id,
        tool: "codex",
        label,
        enabled: true,
        count: null,
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const reply = (id: RpcMessage.RequestId) =>
        write({ _tag: "Exit", clientId: 0, requestId: id, exit: Exit.void }).pipe(
          Effect.andThen(TestHost.settle),
        );

      yield* play.change(box, { checked: false });
      yield* play.change(box, { checked: true });
      const first = yield* Queue.take(sent);
      const second = yield* Queue.take(sent);
      yield* reply(first.id);
      assert.equal(play.root.query(Locator.text("Saved")), undefined);
      yield* reply(second.id);
      assert(play.root.query(Locator.text("Saved")));
      assert.equal(HtmlLocator.checked(play.root.get(box)), true);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a switch keeps its choice when the hub's report comes before its reply, then follows another admin",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      yield* SubscriptionRef.set(state, collecting(true));

      const play = yield* HtmlPlay.make(Collection, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.layer))),
      );

      const checked = () => HtmlLocator.checked(play.root.get(box));

      const report = (enabled: boolean) =>
        SubscriptionRef.set(state, collecting(enabled)).pipe(Effect.andThen(TestHost.settle));

      yield* play.change(box, { checked: false });
      const request = yield* Queue.take(sent);
      assert.deepEqual(request.payload, { machineId: machine.id, tool: "codex", enabled: false });
      yield* report(false);
      yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
      yield* TestHost.settle;
      assert.equal(checked(), false);
      yield* report(true);
      assert.equal(checked(), true);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
