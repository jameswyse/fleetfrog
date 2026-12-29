import { DateTime, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { LibraryRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeTestHub, noLibrary } from "../sessions/testSessions.ts";
import { MachinePage } from "./MachinePage.ts";
import { fleet, live, machine, offline, unconfirmedHub } from "./testFleet.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const sender = {
  ...machine,
  connection: {
    _tag: "Online",
    since: DateTime.makeUnsafe(0),
    capabilities: { policyReadable: true, allowedTiers: ["send"], updatesItself: false },
  },
} as const;

const receiver = {
  ...sender,
  id: offline.id,
  connection: {
    ...sender.connection,
    capabilities: { ...sender.connection.capabilities, allowedTiers: ["receive"] },
  },
} as const;

const id = "cccccccc-0000-4000-8000-000000000008";

const route = (transfer?: string) =>
  AppRoute.Machine({
    params: { machineId: sender.id },
    search: { tab: "files", ...(transfer && { transfer }) },
  });

const initial = { ...fleet, machines: [sender, offline] };
const page = { route: route(), owner: "admin", rescanning: false, removing: null };

for (const started of [true, false]) {
  test(
    started
      ? "a lost Send reply restores progress and Cancel without sending twice"
      : "a lost Send request restores the review until the user retries",
    testEffect(() =>
      Effect.gen(function* () {
        let running = false;

        const hub = yield* makeTestHub(LibraryRpcs.toLayer(noLibrary), (request) => {
          assert(request._tag === "Status" || request._tag === "Send" || request._tag === "Cancel");
          assert.equal(request.id, id);

          if (request._tag === "Cancel") {
            return { _tag: "Cancelled" };
          }

          if (running || request._tag === "Send") {
            return { _tag: "Running", id, bytes: 11, total: 32 };
          }

          return {
            _tag: "Review",
            id,
            machine: sender.id,
            to: receiver.id,
            source: "/Builds",
            destination: "/Inbox",
            files: [{ path: "build.zip", size: 32, previous: 16 }],
            total: 32,
            client: "Build runner",
          };
        });

        const play = yield* HtmlPlay.make(MachinePage, { ...page, route: route(id) }).pipe(
          Effect.provide(yield* Layer.build(hub.ownerLayer)),
        );

        const send = HtmlLocator.role("button", { name: "Send and replace 1 file" });
        yield* TestHost.settle;
        yield* hub.interrupt;
        yield* play.click(send);
        yield* TestHost.settle;
        running = started;
        yield* hub.recover;
        yield* TestClock.adjust("2 seconds");
        yield* TestHost.settle;
        assert.match(hub.requests, [
          { payload: { request: { _tag: "Status", id } } },
          { payload: { request: { _tag: "Send", id, replace: true } } },
          { payload: { request: { _tag: "Status", id } } },
          { payload: { request: { _tag: "Status", id } } },
        ]);

        if (!started) {
          yield* play.expect(Locator.text("Review files")).toExist();
          yield* play.click(send);
          yield* TestHost.settle;
        }

        yield* play.expect(Locator.text("11 bytes of 32 bytes")).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Transfer cancelled")).toExist();
      }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(initial))))),
    ),
  );
}

test(
  "progress and Cancel survive status errors until the same transfer responds",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* makeTestHub(LibraryRpcs.toLayer(noLibrary), (request) => {
        if (request._tag !== "Active") {
          assert(request._tag === "Status" || request._tag === "Cancel");
          assert.equal(request.id, id);
        }

        return request._tag === "Cancel"
          ? { _tag: "Cancelled" }
          : { _tag: "Running", id, bytes: 11, total: 32 };
      });

      const play = yield* HtmlPlay.make(MachinePage, page).pipe(
        Effect.provide(yield* Layer.build(hub.ownerLayer)),
      );

      const cancel = HtmlLocator.role("button", { name: "Cancel" });
      yield* TestHost.settle;
      yield* play.expect(cancel).toExist();
      yield* hub.interrupt;
      play.root.setProps({ ...page, route: route(id) });
      yield* TestHost.settle;
      yield* play.expect(cancel).toExist();
      yield* TestClock.adjust("11 seconds");
      assert(hub.requests.length >= 4);
      yield* TestHost.settle;
      yield* play.expect(cancel).toExist();
      yield* play.expect(Locator.text("11 bytes of 32 bytes")).toExist();
      yield* hub.recover;
      yield* TestClock.adjust("4 seconds");
      yield* TestHost.settle;
      yield* hub.interrupt;
      yield* play.click(cancel);
      yield* TestClock.adjust("11 seconds");
      yield* TestHost.settle;
      yield* play.expect(cancel).toExist();
      yield* hub.recover;
      yield* TestClock.adjust("4 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Transfer cancelled")).toExist();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(initial))))),
  ),
);

test(
  "a background completion leaves focus on the machine tabs",
  testEffect(() =>
    Effect.gen(function* () {
      let done = false;

      const hub = yield* makeTestHub(LibraryRpcs.toLayer(noLibrary), () =>
        done ? { _tag: "Complete", id, total: 32 } : { _tag: "Running", id, bytes: 11, total: 32 },
      );

      const play = yield* HtmlPlay.make(MachinePage, { ...page, route: route(id) }).pipe(
        Effect.provide(yield* Layer.build(hub.ownerLayer)),
      );

      yield* TestHost.settle;
      const overview = HtmlLocator.role("link", { name: "Overview" });
      yield* play.focus(overview);
      done = true;
      yield* TestClock.adjust("2 seconds");
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Sent 32 bytes")));
      yield* play.expect(overview).toBeFocused();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(initial))))),
  ),
);

test(
  "an online destination appears without clearing the chosen files",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* makeTestHub(LibraryRpcs.toLayer(noLibrary), (request) => {
        if (request._tag === "Active") {
          return { _tag: "Idle" };
        }

        assert(request._tag === "List");
        const folder = request.receive ? "/Inbox" : "/Builds";

        return {
          _tag: "Listed",
          roots: [folder],
          folder,
          entries: request.receive ? [] : [{ name: "build.zip", size: 21 }],
        };
      });

      const state = yield* SubscriptionRef.make(live(initial));
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachinePage, page).pipe(
          Effect.provide(yield* Layer.build(hub.ownerLayer)),
        );

        yield* TestHost.settle;
        yield* play.click(HtmlLocator.role("checkbox", { name: "Select build.zip" }));

        const change = (machines: Fleet["machines"]) =>
          SubscriptionRef.set(state, live({ ...fleet, machines })).pipe(
            Effect.andThen(TestHost.settle),
          );

        yield* change([sender, { ...receiver, connection: sender.connection }]);
        assert.equal(play.root.query(Locator.text("/Inbox")), undefined);
        yield* change([sender, receiver]);
        yield* play.expect(Locator.text("/Inbox")).toExist();
        yield* play.expect(Locator.text("1 selected")).toExist();
        const next = { ...receiver, id: MachineId.make(id) };
        yield* change([sender, next, receiver]);
        assert.equal(hub.requests.length, 3);
        yield* change([sender, next, offline]);
        yield* change([sender, next, receiver]);
        assert.match(hub.requests.at(-1), { payload: { request: { machine: receiver.id } } });
        yield* change([{ ...sender, connection: offline.connection }, next, receiver]);
        yield* play.expect(Locator.text("1 selected")).toExist();
        yield* change([sender, next, receiver]);
        yield* play.expect(Locator.text("1 selected")).toExist();
        yield* change([sender, next]);
        assert.match(hub.requests.at(-1), { payload: { request: { machine: next.id } } });
        yield* play.expect(Locator.text("1 selected")).toExist();
      }).pipe(Effect.provide(unconfirmedHub(SubscriptionRef.changes(state))));
    }),
  ),
);

test(
  "sign-in off hides Files even for a direct transfer link",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: route(id),
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert.equal(play.root.query(HtmlLocator.role("link", { name: "Files" })), undefined);
      yield* play.expect(Locator.text("Overview")).toExist();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(initial))))),
  ),
);

test(
  "sign-in off hides the file transfer setup prompt",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachinePage, {
        route: AppRoute.Machine({ params: { machineId: machine.id }, search: { tab: "settings" } }),
        owner: null,
        rescanning: false,
        removing: null,
      });

      assert.equal(play.root.query(Locator.text("File transfers")), undefined);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
