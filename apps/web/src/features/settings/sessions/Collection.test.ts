import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { SessionCollectionUnavailable } from "@fleetfrog/protocol/dashboard/rpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  at,
  controlledHub,
  fleet,
  live,
  machine,
  offline,
  unconfirmed,
} from "../../fleet/testFleet.ts";
import { testSessionHub } from "../../sessions/testSessions.ts";
import { Collection } from "./Collection.ts";

const studio = HtmlLocator.role("button", { name: "studio" });
const label = "Collect Codex sessions on studio";
const box = HtmlLocator.role("checkbox", { name: label });

const collecting = (enabled: boolean) =>
  live({
    ...fleet,
    machines: [
      {
        ...machine,
        purpose: null,
        connection: {
          _tag: "Online",
          since: at,
          capabilities: { allowedTiers: ["sessions"], policyReadable: true, updatesItself: true },
        },
        links: [],
        features: { repositories: true, sessions: true },
        sessionCollection: [
          { tool: "codex", enabled },
          { tool: "claude-code", enabled: true },
        ],
      },
    ],
  });

test(
  "a refused change shows until the hub refuses it, then goes back and says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      yield* SubscriptionRef.set(state, collecting(true));

      const play = yield* HtmlPlay.make(Collection, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      yield* play.click(studio);
      yield* play.change(box, { checked: false });
      assert.equal(HtmlLocator.checked(play.root.get(box)), false);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: (yield* Queue.take(sent)).id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      assert.equal(HtmlLocator.checked(play.root.get(box)), true);
      assert(play.root.query(Locator.text(unconfirmed)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a switch keeps its first choice until the hub has it, so two changes can't arrive out of order",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      yield* SubscriptionRef.set(state, collecting(true));

      const play = yield* HtmlPlay.make(Collection, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      yield* play.click(studio);
      yield* play.change(box, { checked: false });
      yield* play.change(box, { checked: true });
      assert.equal(HtmlLocator.checked(play.root.get(box)), false);
      const request = yield* Queue.take(sent);
      assert.equal(yield* Queue.size(sent), 0);
      yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit: Exit.void });
      yield* TestHost.settle;
      yield* play.change(box, { checked: true });
      assert.match((yield* Queue.take(sent)).payload, { enabled: true });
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
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      const checked = () => HtmlLocator.checked(play.root.get(box));

      const report = (enabled: boolean) =>
        SubscriptionRef.set(state, collecting(enabled)).pipe(Effect.andThen(TestHost.settle));

      yield* play.click(studio);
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

test(
  "finding another machine by hostname keeps an in-flight collection change",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      const tools = [{ tool: "codex", enabled: true }] as const;
      yield* SubscriptionRef.set(
        state,
        live({
          ...fleet,
          machines: [
            { ...machine, sessionCollection: tools },
            {
              ...offline,
              customName: "Home",
              info: { ...offline.info, hostname: "garage" },
              sessionCollection: tools,
            },
          ],
        }),
      );

      const play = yield* playWithToasts((h) => Collection(h, { props: { owner: "tester" } })).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      const search = HtmlLocator.role("searchbox", { name: "Search machines" });

      yield* play.click(studio);
      yield* play.change(box, { checked: false });
      const request = yield* Queue.take(sent);
      yield* play.type(search, "GARAGE");
      yield* play.expect(HtmlLocator.role("heading", { name: "Home" })).toExist();
      yield* play.expect(box).toBeAbsent();
      yield* play.type(search, "shed");
      yield* play.expect(Locator.text("No matching machines")).toExist();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      yield* play
        .expect(noticeSaying(`Collect Codex sessions on studio. ${unconfirmed}`))
        .toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Clear the search" }));
      yield* play.expect(search).toBeFocused();
      assert.equal(HtmlLocator.checked(play.root.get(box)), true);
      yield* play
        .expect(
          Locator.text(unconfirmed).pipe(
            Locator.inside(
              HtmlLocator.role("list", { name: "Session collection by machine and agent" }),
            ),
          ),
        )
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "All off sends one request while collapsed and a failed save restores every selection",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      yield* SubscriptionRef.set(state, collecting(true));

      const play = yield* HtmlPlay.make(Collection, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      const claude = HtmlLocator.role("checkbox", {
        name: "Collect Claude Code sessions on studio",
      });

      yield* play.expect(box).toBeAbsent();
      yield* play.click(HtmlLocator.role("button", { name: "All off for studio" }));
      const request = yield* Queue.take(sent);
      assert.deepEqual(request.payload, { machineId: machine.id, tool: "all", enabled: false });
      assert.equal(yield* Queue.size(sent), 0);
      yield* play.expect(Locator.text("Off")).toExist();
      yield* play.click(studio);

      for (const control of [box, claude]) {
        assert.equal(HtmlLocator.checked(play.root.get(control)), false);
      }

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Off")).toBeAbsent();

      for (const control of [box, claude]) {
        assert.equal(HtmlLocator.checked(play.root.get(control)), true);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "All on restores the switches and explains when collection becomes unavailable",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, state, write } = yield* controlledHub;
      const sessions = yield* testSessionHub;
      yield* SubscriptionRef.set(state, collecting(false));

      const play = yield* HtmlPlay.make(Collection, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(Layer.mergeAll(hub, sessions.ownerLayer))),
      );

      yield* play.click(HtmlLocator.role("button", { name: "All on for studio" }));
      yield* play.click(studio);
      assert.equal(HtmlLocator.checked(play.root.get(box)), true);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: (yield* Queue.take(sent)).id,
        exit: Exit.fail(new SessionCollectionUnavailable()),
      });
      yield* TestHost.settle;
      assert.equal(HtmlLocator.checked(play.root.get(box)), false);
      yield* play
        .expect(
          Locator.text(
            "Not saved. This machine can't collect sessions right now. Check its connection and session settings.",
          ),
        )
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
